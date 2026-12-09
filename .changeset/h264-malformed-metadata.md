---
"@millicast/sdk": patch
---

Keep receiving video when a publisher sends a malformed H.264 SPS, PPS or SEI with metadata extraction enabled: the bad metadata is dropped instead of stopping the receiver transform.
