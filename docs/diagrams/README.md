# Architecture diagrams

Excalidraw sources for the diploma figures. Each `.excalidraw` file is one figure.

| #   | File                                     | Figure                                                                      | Type          |
| --- | ---------------------------------------- | --------------------------------------------------------------------------- | ------------- |
| 1   | `01-system-context.excalidraw`           | System context: local-first app, its local stores and the only remote calls | flowchart     |
| 2   | `02-process-architecture.excalidraw`     | Electron main / preload / renderer split, IPC bridge and QVAC worker        | flowchart     |
| 3   | `03-renderer-layers.excalidraw`          | Renderer layers (Feature-Sliced Design) and routes                          | flowchart     |
| 4   | `04-main-modules.excalidraw`             | Main-process modules and their dependencies                                 | flowchart     |
| 5   | `05-data-model.excalidraw`               | Encrypted SQLite data model (schema V6)                                     | ER diagram    |
| 6   | `06-auth-sequence.excalidraw`            | Master-key setup and unlock (Argon2id + SQLCipher)                          | sequence      |
| 7   | `07-chat-agent-sequence.excalidraw`      | AI CFO chat: grounding, RAG, tool-calling loop, streaming                   | sequence      |
| 8   | `08-rag-pipeline.excalidraw`             | RAG indexing and retrieval with QVAC HyperDB                                | flowchart     |
| 9   | `09-receipt-parsing-sequence.excalidraw` | Invoice / receipt parsing with the on-device vision model                   | sequence      |
| 10  | `10-voice-sequence.excalidraw`           | Voice input (Whisper STT) and spoken answers (Supertonic TTS)               | sequence      |
| 11  | `11-model-lifecycle.excalidraw`          | Lifecycle of the shared multimodal model                                    | state diagram |
| 12  | `12-build-deployment.excalidraw`         | Build and packaging pipeline (Electron Forge + Vite + QVAC plugin)          | flowchart     |

## Open / export

- Open a file at <https://excalidraw.com> (menu → Open) or with the VS Code
  "Excalidraw" extension; edit freely.
- Export: menu → Export image → PNG (scale 2x–3x for print) or SVG.
- The ER diagram (Figure 5) uses crow's-foot arrowheads, which need a recent
  Excalidraw build (excalidraw.com supports them).
