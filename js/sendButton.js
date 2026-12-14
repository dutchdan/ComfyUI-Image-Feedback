import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_TYPE = "ImageFeedbackSend";
const TOAST_ID = "image-feedback-toasts";

function showToast(message, isError = false) {
    let container = document.getElementById(TOAST_ID);
    if (!container) {
        container = document.createElement("div");
        container.id = TOAST_ID;
        container.style.cssText =
            "position:fixed;bottom:16px;right:16px;z-index:10000;display:flex;flex-direction:column;gap:8px;pointer-events:none;";
        document.body.appendChild(container);
    }
    const el = document.createElement("div");
    el.textContent = message;
    el.style.cssText =
        `padding:10px 14px;border-radius:6px;color:#fff;font:13px/1.4 sans-serif;` +
        `box-shadow:0 2px 8px rgba(0,0,0,.4);max-width:340px;` +
        `background:${isError ? "#b3261e" : "#2e7d32"};`;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4000);
}

// Fetch a /view URL and normalise the result to a PNG blob
// (mirrors the frontend's own copyImageToClipboard / fetchClipboardPng).
async function fetchPngBlob(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`image request failed (${res.status})`);
    const blob = await res.blob();
    if (blob.type === "image/png") return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("PNG conversion failed"))),
            "image/png"
        );
    });
}

// Resolve the node connected to one of our IMAGE inputs.
// Litegraph links come as arrays [id, originNode, originSlot, targetNode, targetSlot, type]
// or, in newer builds, as objects with origin_id. Handle both.
function linkedNodeId(node, inputName) {
    const input = node.inputs?.find((i) => i.name === inputName);
    if (!input || input.link == null) return null;
    const link = app.graph?.links?.[input.link];
    if (!link) return null;
    const originId = Array.isArray(link) ? link[1] : link.origin_id ?? link.originNodeId;
    return originId ?? null;
}

// Fallback: find the image the source node is currently displaying
// (PreviewImage/SaveImage render via a DOM widget holding an <img>).
async function fetchSourceNodeImage(srcNode) {
    for (const widget of srcNode.widgets ?? []) {
        const root = widget.element ?? widget.domWidget?.element;
        const img = root?.querySelector?.("img") ?? (root?.tagName === "IMG" ? root : null);
        if (img?.src) return await fetchPngBlob(img.src);
    }
    return null;
}

async function sendImage() {
    const srcId = linkedNodeId(this, "source");
    const tgtId = linkedNodeId(this, "target");
    if (srcId == null) {
        showToast("Image Feedback: nothing wired into 'source'.", true);
        return;
    }
    if (tgtId == null) {
        showToast("Image Feedback: nothing wired into 'target'.", true);
        return;
    }
    const srcNode = app.graph.getNodeById(srcId);
    const tgtNode = app.graph.getNodeById(tgtId);
    if (!tgtNode) {
        showToast("Image Feedback: target node not found on the canvas.", true);
        return;
    }

    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        showToast(
            "Image Feedback: this browser/context doesn't support clipboard writes " +
                "(needs localhost or HTTPS).",
            true
        );
        return;
    }

    // 1. Get the image: prefer the copy our Python node saved during the last
    //    execution; fall back to whatever the source node is displaying.
    let pngPromise;
    try {
        pngPromise = fetchPngBlob(
            api.apiURL(
                `/view?filename=${encodeURIComponent(this.id)}.png&subfolder=image_feedback&type=temp`
            )
        );
    } catch {
        pngPromise = null;
    }
    if (!pngPromise) {
        try {
            pngPromise = fetchSourceNodeImage(srcNode);
        } catch {
            pngPromise = null;
        }
    }
    if (!pngPromise) {
        showToast("Image Feedback: no image yet — run the graph first.", true);
        return;
    }

    // 2. Copy to clipboard. Passing the promise into ClipboardItem keeps the
    //    user-activation from the button click alive (same trick the frontend
    //    uses for its own Copy Image).
    try {
        const write = navigator.clipboard.write([
            new ClipboardItem({ "image/png": pngPromise }),
        ]);
        await write;
    } catch (e) {
        showToast(`Image Feedback: clipboard copy failed (${e?.message ?? e}).`, true);
        return;
    }

    // 3. Paste into the target LoadImage node.
    const blob = await pngPromise;
    const file = new File([blob], `feedback_${this.id}_${Date.now()}.png`, {
        type: "image/png",
    });
    try {
        if (typeof tgtNode.pasteFiles === "function") {
            // Installed on LoadImage nodes by the frontend: uploads to
            // /upload/image and sets the node's image widget.
            tgtNode.pasteFiles([file]);
        } else if (typeof tgtNode.pasteFile === "function") {
            tgtNode.pasteFile(file);
        } else {
            // Manual fallback: upload, then set the combo widget ourselves.
            const fd = new FormData();
            fd.append("image", file, file.name);
            fd.append("type", "input");
            fd.append("overwrite", "true");
            const res = await api.fetchApi("/upload/image", {
                method: "POST",
                body: fd,
            });
            if (!res.ok) throw new Error(`upload failed (${res.status})`);
            const data = await res.json();
            const widget = tgtNode.widgets?.find((w) => w.name === "image");
            if (!widget) throw new Error("target node has no 'image' widget");
            widget.value = data.name;
            if (widget.options?.values && !widget.options.values.includes(data.name)) {
                widget.options.values.push(data.name);
            }
            widget.callback?.(data.name);
        }
        tgtNode.setDirtyCanvas?.(true, true);
        showToast("Image Feedback: copied to clipboard and sent to target.");
    } catch (e) {
        showToast(`Image Feedback: paste into target failed (${e?.message ?? e}).`, true);
    }
}

app.registerExtension({
    name: "ImageFeedback.SendButton",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            this.addWidget("button", "send", null, () => sendImage.call(this), {
                serialize: false,
            });
            this.serialize_widgets = true;
        };
    },
});