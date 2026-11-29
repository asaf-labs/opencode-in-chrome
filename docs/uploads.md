# File uploads and paste

`upload_files` sets an HTML file input to selected local files and dispatches `input`/`change` events. `paste` sends explicitly supplied text or files to a page's paste handler. Neither reads nor changes the operating-system clipboard, and neither opens a native file picker.

Use a fresh `read_page` in the selected profile and session-owned tab. Snapshots include hidden file inputs with `accept`, `multiple` and `hidden` metadata. Choose the input that belongs to the intended upload control. File paths refer to the computer running the MCP, even when you are chatting from a phone.

```text
upload_files({profileID, tabID, ref, paths: ["C:\\images\\frame08.png"]})
paste({profileID, tabID, ref, paths: ["C:\\images\\frame08.png"]})
paste({profileID, tabID, ref, text: "Text to paste"})
```

For `paste`, pass exactly one of `paths` or `text`. The target must be visible and enabled. Text insertion has a default implementation for ordinary inputs, textareas and contenteditable editors if the page does not cancel the paste event. Image paste needs a site handler; sites that require trusted native paste events may reject it. Prefer `upload_files` when a file input is available.

Select only files the user requested to send to the destination site. Up to 10 files, totaling 10 MiB, are read before dispatch. Directories and larger payloads are rejected. File names, MIME types and bytes reach the selected page, but local directory paths are not forwarded to the extension. Common image, audio, video, text and PDF extensions have MIME mappings; unknown types use `application/octet-stream`. File inputs enforce their `multiple` and `accept` constraints.

`dispatched: true` means the event was sent, not that the website accepted or finished uploading the data. Check the page for its preview or confirmation before submitting. There are no automatic retries: a page may already have started sending files when an action is cancelled or its response is lost.

Native `Ctrl+V` remains unavailable because it would use whatever happens to be on the system clipboard. Use the explicit `paste` tool instead. No additional Chrome permission is required. Reload/activate the installed extension update and refresh the MCP catalog to discover the two tools.

Click validation now checks whether the original dispatch coordinates still hit the same element. A harmless change to its center no longer rejects the click. Covered targets, expired refs, changed documents and shifted iframe boundaries remain guarded.
