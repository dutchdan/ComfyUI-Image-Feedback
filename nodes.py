import logging
import os
import re
import time

import numpy as np
from PIL import Image

import folder_paths


def _temp_dir():
    return os.path.join(folder_paths.get_temp_directory(), "image_feedback")


# Housekeeping only: freshness is enforced client-side (the send button only
# fetches a copy after this node has executed in the current session).
_STALE_AGE_SECONDS = 24 * 60 * 60


def _sweep_stale_images():
    """Remove old temp copies, without touching files a live process may use.

    ComfyUI's temp directory survives restarts and can be shared by several
    ComfyUI processes. Deleting every PNG at import could wipe a copy written
    by another process mid-run, so only files older than a day are removed.
    """
    temp_dir = _temp_dir()
    cutoff = time.time() - _STALE_AGE_SECONDS
    try:
        entries = os.scandir(temp_dir)
    except FileNotFoundError:
        return
    with entries:
        for entry in entries:
            if not entry.name.endswith((".png", ".promptid", ".png.tmp")):
                continue
            try:
                if entry.stat().st_mtime < cutoff:
                    os.remove(entry.path)
            except OSError:
                # Another process may hold the file; the next sweep gets it.
                pass


_sweep_stale_images()


class ImageFeedbackSend:
    """Wiring-only identity node for the Image Feedback send button.

    The `source` and `target` IMAGE inputs exist so you can draw wires from
    the nodes involved: wire `source` from the Preview/Save Image node (or
    anything upstream of it) whose image you want to copy, and `target` from
    the LoadImage node you want to paste into. The tensors themselves are
    decorative — on every execution the node keeps a copy of the source image
    in the temp directory, and the "send" button (added client-side by
    js/sendButton.js) copies that image to the clipboard and pastes it into
    the target LoadImage node.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "source": (
                    "IMAGE",
                    {
                        "tooltip": "Identity only: wire this from the Preview/Save Image node (or its source) whose image should be copied."
                    },
                ),
                "target": (
                    "IMAGE",
                    {
                        "tooltip": "Identity only: wire this from the LoadImage node that should receive the pasted image."
                    },
                ),
            },
            "hidden": {"unique_id": "UNIQUE_ID", "prompt_id": "PROMPT_ID"},
        }

    RETURN_TYPES = ()
    FUNCTION = "send"
    OUTPUT_NODE = True

    CATEGORY = "image/feedback"
    DESCRIPTION = (
        "Adds a 'send' button that copies the image from the node wired to "
        "'source' to the clipboard and pastes it into the LoadImage node "
        "wired to 'target'."
    )

    def send(self, source, target, unique_id, prompt_id=None):
        # Keep a copy of the source image so the frontend button can fetch it
        # at click time via /view?filename=<unique_id>.png&subfolder=image_feedback&type=temp
        # A sidecar <unique_id>.promptid records which execution the copy came
        # from, so the frontend can reject it when the node did not execute in
        # the last run (e.g. source re-wired mid-session, or the node was
        # served from cache).
        # NOTE: only the first image of a batch is copied (see README limits).
        # A failure here must never fail the whole execution: this node is
        # decorative plumbing, so log and carry on.
        try:
            if source.shape[0] == 0:
                return ()
            # ASCII mode matches JS's \w, so the frontend fetches the same name.
            safe_id = re.sub(r"[^\w.-]", "_", str(unique_id), flags=re.ASCII)
            temp_dir = _temp_dir()
            os.makedirs(temp_dir, exist_ok=True)
            img = 255.0 * source[0].cpu().numpy()
            # NaN/Inf from a hiccupy upstream would cast to garbage bytes;
            # map them into range before the uint8 cast.
            img = np.nan_to_num(img, nan=0.0, posinf=255.0, neginf=0.0)
            img = img.clip(0, 255).astype(np.uint8)
            if img.ndim == 3 and img.shape[2] == 4:
                # RGBA/mask-batch tensors would make PIL's RGB path blow up.
                img = img[..., :3]
            elif img.ndim == 3 and img.shape[2] == 1:
                # Single-channel tensor: (H, W, 1) confuses PIL's mode
                # detection, so drop the channel axis.
                img = img[..., 0]
            png_path = os.path.join(temp_dir, f"{safe_id}.png")
            # Save to a scratch name, then replace: os.replace is atomic on
            # NTFS and POSIX, so a click can never /view-fetch a half-written
            # PNG while this save is in flight.
            tmp_path = png_path + ".tmp"
            Image.fromarray(img).save(tmp_path)
            os.replace(tmp_path, png_path)
            try:
                with open(png_path + ".promptid", "w") as fh:
                    fh.write(str(prompt_id or ""))
            except OSError:
                pass
        except Exception:
            logging.exception("Image Feedback: could not save temp copy")
        return ()


NODE_CLASS_MAPPINGS = {
    "ImageFeedbackSend": ImageFeedbackSend,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageFeedbackSend": "Image Feedback",
}