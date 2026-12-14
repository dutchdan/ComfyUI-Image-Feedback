import os

import numpy as np
from PIL import Image

import folder_paths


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

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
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
        out_dir = os.path.join(
            folder_paths.get_temp_directory(), "image_feedback"
        )
        os.makedirs(out_dir, exist_ok=True)
        img = (255.0 * source[0].cpu().numpy()).clip(0, 255).astype(np.uint8)
        Image.fromarray(img).save(os.path.join(out_dir, f"{unique_id}.png"))
        # Pass the images through untouched.
        return (source,)


NODE_CLASS_MAPPINGS = {
    "ImageFeedbackSend": ImageFeedbackSend,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageFeedbackSend": "Image Feedback (Send)",
}