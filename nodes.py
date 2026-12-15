import logging
import os
import re

import numpy as np
from PIL import Image

import folder_paths


def _temp_dir():
    return os.path.join(folder_paths.get_temp_directory(), "image_feedback")


def _sweep_stale_images():
    """Delete copies left over from previous server sessions.

    ComfyUI's temp directory survives restarts, so without this sweep the
    send button could fetch a stale image from an earlier session even if
    the graph never ran in this one. Files written after this point are
    guaranteed to come from a live-session execution.
    """
    temp_dir = _temp_dir()
    try:
        entries = os.listdir(temp_dir)
    except FileNotFoundError:
        return
    for name in entries:
        if not name.endswith(".png"):
            continue
        try:
            os.remove(os.path.join(temp_dir, name))
        except OSError:
            # Another process may hold the file; the next sweep will get it.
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
            "hidden": {"unique_id": "UNIQUE_ID"},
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

    def send(self, source, target, unique_id):
        # Keep a copy of the source image so the frontend button can fetch it
        # at click time via /view?filename=<unique_id>.png&subfolder=image_feedback&type=temp
        # NOTE: only the first image of a batch is copied (see README limits).
        # A failure here must never fail the whole execution: this node is
        # decorative plumbing, so log and carry on.
        try:
            if source.shape[0] == 0:
                return ()
            safe_id = re.sub(r"[^\w.-]", "_", str(unique_id))
            os.makedirs(_temp_dir(), exist_ok=True)
            img = (255.0 * source[0].cpu().numpy()).clip(0, 255).astype(np.uint8)
            if img.ndim == 3 and img.shape[2] == 4:
                # RGBA/mask-batch tensors would make PIL's RGB path blow up.
                img = img[..., :3]
            elif img.ndim == 3 and img.shape[2] == 1:
                # Single-channel tensor: (H, W, 1) confuses PIL's mode
                # detection, so drop the channel axis.
                img = img[..., 0]
            Image.fromarray(img).save(os.path.join(_temp_dir(), f"{safe_id}.png"))
        except Exception:
            logging.exception("Image Feedback: could not save temp copy")
        return ()


NODE_CLASS_MAPPINGS = {
    "ImageFeedbackSend": ImageFeedbackSend,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageFeedbackSend": "Image Feedback",
}