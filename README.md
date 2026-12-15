# ComfyUI-Image-Feedback

A tiny ComfyUI custom node that adds a **send** button to the graph. One click:

1. copies the image from your **Preview Image / Save Image** node to the system clipboard, and
2. pastes it into a **Load Image** node — uploaded to ComfyUI's `input/` folder and set as that node's image.

No more right-click → *Copy Image*, alt-tab, right-click → *Paste from clipboard*. One button does both.

## How it works

The node has two IMAGE inputs, `source` and `target`. They are **identity wires, not data pipes**:

- Wire **`source`** from the IMAGE output of the Preview Image or Save Image node whose image you want to copy. (In current ComfyUI builds both nodes pass their images through via an IMAGE output, so the wire comes straight from them. On older frontends they have no passthrough output — wire from anything upstream of them instead.)
- Wire **`target`** from the IMAGE output of the Load Image node that should receive the paste.

The tensors flowing through the node are decorative. During every graph execution the node keeps a copy of the source image in `ComfyUI/temp/image_feedback/<node_id>.png`; when you click **send**, the frontend button:

1. fetches that copy (falling back to whatever image the source node is currently displaying),
2. writes it to the clipboard via the async Clipboard API (`navigator.clipboard.write`, PNG — pasteable into any app),
3. hands the same image to the target Load Image node's `pasteFiles()` — the frontend's own paste plumbing — which uploads it and sets the node's `image` widget.

## Install

**Via ComfyUI-Manager:** search for *Image Feedback* (once listed).

**Manually:**

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/dutchdan/ComfyUI-Image-Feedback
```

Restart ComfyUI. The node appears under `image/feedback` as **Image Feedback**.

## Usage

1. Build a graph:
   - Load Image → Preview Image (what you want to copy)
   - Load Image (the receiver — can be anywhere on the canvas)
   - Image Feedback: `source` ← Preview/Save Image output, `target` ← Load Image output
2. **Run the graph once** so the source image exists.
3. Click **send** on the Image Feedback node.
4. The image is on your clipboard *and* loaded into the target Load Image node. Paste it anywhere with Ctrl+V.

## Notes & limits

- **Run the graph first.** The button copies what the source node last rendered; if nothing has run yet you'll get a toast telling you so.
- **Clipboard needs a secure context.** `navigator.clipboard` works on `localhost` and the ComfyUI desktop app; if you reach ComfyUI over a plain-HTTP LAN IP the browser blocks clipboard writes.
- **Batches:** only the first image of a batch is copied/pasted.
- The pasted file lands in `ComfyUI/input/` as `feedback_<node_id>_<timestamp>.png`, so it shows up in the Load Image dropdown like any upload.
- The temp copy is keyed by node id: if two different graphs both have an Image Feedback node with the same id in one server session, the last one to run wins the file. You can never paste a wrong image from it (a stale fetch fails and the button falls back to the node's displayed image), but the file itself is shared. The same applies when several users share one ComfyUI server: on a shared server the temp copy (and the clipboard result) can be overwritten by whoever ran last.

## Requirements

ComfyUI with a current frontend (tested against frontend 1.61.x, classic canvas). No Python dependencies beyond stock ComfyUI.

## License

MIT