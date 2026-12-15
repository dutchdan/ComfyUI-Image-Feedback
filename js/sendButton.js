import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_TYPE = "ImageFeedbackSend";
const TOAST_ID = "image-feedback-toasts";

// Which ImageFeedback nodes have executed in the *current* graph/session.
// The server sweeps its stale copies on startup; this tracker covers
// mid-session staleness (graph switched or reloaded without a run), so we
// never offer yesterday's image as if it were fresh.
const executedNodes = new Set();

// Prompt id of the last execution the frontend saw start. The server node
// stamps each temp copy with its prompt id; if our node is not in the set
// for that run, its temp copy is from an older execution and must not be
// trusted (source re-wired mid-session, node cache-skipped, etc.).
let lastExecutedPromptId = null;

// promptId per executed node id, recorded when the node ran, so the temp
// copy can be validated against the run that produced it.
const nodePromptIds = new Map();

api.addEventListener("execution_start", (event) => {
    executedNodes.clear();
    nodePromptIds.clear();
    lastExecutedPromptId = event?.detail?.prompt_id ?? null;
});
// ComfyUI dispatches `executing` with the bare node id as `detail`; some
// frontends wrap it as { node: id }. Accept both.
api.addEventListener("executing", (event) => {
    const detail = event?.detail;
    const id = detail?.node ?? detail;
    if (typeof id === "number" || typeof id === "string") {
        executedNodes.add(String(id));
        if (lastExecutedPromptId != null) {
            nodePromptIds.set(String(id), String(lastExecutedPromptId));
        }
    }
});
// `executed` carries the real (non-display) node id plus its prompt id, which
// also covers nodes shown through group wrappers.
api.addEventListener("executed", ({ detail }) => {
    if (detail?.node != null) {
        executedNodes.add(String(detail.node));
        if (detail.prompt_id != null) {
            nodePromptIds.set(String(detail.node), String(detail.prompt_id));
        }
    }
});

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
    bitmap.close();
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("PNG conversion failed"))),
            "image/png"
        );
    });
}

// Resolve the node connected to one of our IMAGE inputs.
// Litegraph links come as arrays [id, originNode, originSlot, targetNode, targetSlot, type]
// or, in newer builds, as objects with origin_id. graph.links itself is a plain
// object on the classic frontend but a Map on newer (LGWeb) canvases.
function linkedNodeId(node, inputName) {
    const input = node.inputs?.find((i) => i.name === inputName);
    if (!input || input.link == null) return null;
    const links = app.graph?.links;
    const link = links instanceof Map ? links.get(input.link) : links?.[input.link];
    if (!link) return null;
    const originId = Array.isArray(link) ? link[1] : link.origin_id ?? link.originNodeId;
    return originId ?? null;
}

// Fallback: find the image the source node is currently displaying
// (PreviewImage/SaveImage render via a DOM widget holding an <img>).
async function fetchSourceNodeImage(srcNode) {
    // Current frontends keep static previews in node.imgs (HTMLImageElements
    // drawn on the canvas), not in a widget's DOM element.
    const preview = srcNode?.imgs?.[srcNode.imageIndex ?? 0];
    if (preview?.src) return await fetchPngBlob(preview.src);
    // Older/custom nodes may put the image inside a DOM widget instead.
    for (const widget of srcNode?.widgets ?? []) {
        const root = widget.element ?? widget.domWidget?.element;
        const img = root?.querySelector?.("img") ?? (root?.tagName === "IMG" ? root : null);
        if (img?.src) return await fetchPngBlob(img.src);
    }
    return null;
}

// Read the <id>.promptid sidecar the server node writes next to its temp
// copy. Returns the prompt id of the execution that saved the image, or
// null if there is no sidecar.
async function fetchSidecarPromptId(safeId) {
    const res = await fetch(
        api.apiURL(
            `/view?filename=${encodeURIComponent(
                safeId
            )}.promptid&subfolder=image_feedback&type=temp&_r=${Date.now()}`
        )
    );
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    return text.length ? text : null;
}

// Resolve the image without awaiting it: the promise is handed straight to
// ClipboardItem so clipboard.write() stays inside the button's user activation
// (the same pattern ComfyUI uses for its own Copy Image).
async function resolvePngBlob(node, srcNode) {
    if (executedNodes.has(String(node.id))) {
        try {
            // Same ASCII-safe id the Python node uses for the temp filename.
            const safeId = String(node.id).replace(/[^\w.-]/g, "_");
            // Trust the temp copy only if it was written by an execution we
            // actually saw this node run. A sidecar from an older run (e.g.
            // the source wire changed since) means the PNG is stale.
            const sidecarId = await fetchSidecarPromptId(safeId);
            const knownId = nodePromptIds.get(String(node.id));
            if (sidecarId != null && (knownId == null || sidecarId === knownId)) {
                return await fetchPngBlob(
                    api.apiURL(
                        `/view?filename=${encodeURIComponent(
                            safeId
                        )}.png&subfolder=image_feedback&type=temp`
                    )
                );
            }
        } catch {
            // Stale/missing copy: fall back to what the source node shows.
        }
    }
    return (await fetchSourceNodeImage(srcNode).catch(() => null)) ?? null;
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

    // Start resolving the image now, but don't await it: the promise goes
    // straight into ClipboardItem so write() happens during the button click's
    // user activation. Pasting is independent of the clipboard outcome.
    const pngPromise = resolvePngBlob(this, srcNode);

    let clipboardDone;
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        try {
            clipboardDone = navigator.clipboard
                .write([
                    new ClipboardItem({
                        "image/png": pngPromise.then((blob) => {
                            if (!blob) throw new Error("no image yet");
                            return blob;
                        }),
                    }),
                ])
                .then(() => null, (e) => e);
        } catch (e) {
            clipboardDone = Promise.resolve(e);
        }
    } else {
        clipboardDone = Promise.resolve(
            new Error(
                "this browser/context doesn't support clipboard writes (needs localhost or HTTPS)"
            )
        );
    }

    const pngBlob = await pngPromise.catch(() => null);
    if (!pngBlob) {
        showToast("Image Feedback: no image yet — run the graph first.", true);
        return;
    }

    // Paste into the target LoadImage node. pasteFiles() is async in current
    // frontends: it uploads via /upload/image before setting the widget.
    const file = new File([pngBlob], `feedback_${this.id}_${Date.now()}.png`, {
        type: "image/png",
    });
    try {
        if (typeof tgtNode.pasteFiles === "function") {
            // Installed on LoadImage nodes by the frontend: uploads to
            // /upload/image and sets the node's image widget. Awaited so a
            // rejection lands in our catch instead of silently vanishing.
            await tgtNode.pasteFiles([file]);
        } else if (typeof tgtNode.pasteFile === "function") {
            await tgtNode.pasteFile(file);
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
            // Match the frontend's own convention for nested uploads.
            const fullName =
                data.subfolder && data.subfolder.length
                    ? `${data.subfolder}/${data.name}`
                    : data.name;
            widget.value = fullName;
            const values = widget.options?.values;
            if (Array.isArray(values) && !values.includes(fullName)) {
                values.push(fullName);
            }
            widget.callback?.(fullName);
        }
        tgtNode.setDirtyCanvas?.(true, true);
    } catch (e) {
        showToast(`Image Feedback: paste into target failed (${e?.message ?? e}).`, true);
    }

    const clipboardError = await clipboardDone;
    if (clipboardError) {
        showToast(
            `Image Feedback: clipboard copy failed (${clipboardError?.message ?? clipboardError}).`,
            true
        );
    }
}

app.registerExtension({
    name: "ImageFeedback.SendButton",

    // A freshly loaded workflow has not executed anything yet.
    configure() {
        executedNodes.clear();
        nodePromptIds.clear();
        lastExecutedPromptId = null;
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            this.addWidget("button", "send", null, () => {
                // Guard against double-clicks firing two clipboard writes
                // and two uploads.
                if (this._imageFeedbackSending) return;
                this._imageFeedbackSending = true;
                Promise.resolve(sendImage.call(this)).finally(
                    () => (this._imageFeedbackSending = false)
                );
            }, {
                serialize: false,
            });
        };
    },
});
