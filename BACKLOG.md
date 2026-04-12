# Backlog

Parking lot for future work, ideas, and experiments. Items here are not committed to — they're candidates for future sessions.

## ✅ Phase 1: Foundation (Complete)

- [x] OCI credential loading from `~/.oci/config`
- [x] OCI REST API request signing (RSA-SHA256, no SDK dependency)
- [x] Image conversion pipeline: download → unzip → qcow2 (ARM64 + x86)
- [x] Object Storage bucket operations (ensure, upload)
- [x] Custom image import + shape compatibility management
- [x] VCN/subnet/IGW/security list setup (idempotent)
- [x] Instance launch (ARM64 shape + x86 shape)
- [x] Integration tests (8 unit + 11 integration)
- [x] `.env` credential loading for local development

## ✅ Phase 2: Secure Provisioning (Complete for x86)

- [x] OCI serial console connection management (create/wait/delete)
- [x] Serial console SSH with ssh-rsa host key fix
- [x] RouterOS first-boot flow handling (login → license → password → CLI)
- [x] Prompt detection for reliable console interaction
- [x] Security list lifecycle: lock → boot → console → open
- [x] RouterOS provisioning script (user, SSH key, firewall, identity)
- [x] Port preset management (ssh, webfig, winbox, api)
- [x] End-to-end verified on x86 E2.1.Micro (CHR 7.22.1)
- [ ] **ARM64 A1.Flex launch** — image ready, blocked by capacity in us-sanjose-1
- [ ] **SSH key import via console** — `/user ssh-keys add` untested with long key strings

## Phase 3: Automation & Publishing

- [ ] GitHub Actions workflow: build + test on new RouterOS versions
- [ ] GitHub Releases: publish QCOW2 per version (all 4 channels)
- [ ] Oracle bucket: auto-publish on new RouterOS versions
- [ ] Version detection: monitor MikroTik download server for new releases
- [ ] Pico CSS docs site enhancement (download links, setup guide)

## Phase 4: Image Customization

- [ ] Larger disk images (beyond 128 MiB default) for `/container` support
- [ ] Extra partition for container storage (pre-formatted)
- [ ] Pre-configured images with device-mode enabled
- [ ] Oracle Cloud metadata integration (if feasible — RouterOS has no native support)

## Phase 5: Multi-Cloud

- [ ] Other ARM64 cloud providers (Hetzner, AWS Graviton, etc.)
- [ ] Platform-specific image tweaks (different hypervisor requirements)
- [ ] Unified CLI: `chr-armed deploy --provider oracle|aws|hetzner`

## Ideas & Experiments

- **AWS Graviton ARM64 boot loop:** CHR ARM64 kernel 5.6.3 doesn't boot on Graviton (empty DTB + ACPI incompatibility). The `extra-nic.npk` approach is correct in theory but untestable until MikroTik ships a CHR ARM64 image with proper AWS Nitro ACPI support. Track MikroTik releases for a newer ARM64 kernel. Until then, AWS support is x86 only.
- **AWS x86 baseline test:** To validate the test infrastructure (script, vmimport, security groups), run a t3.small x86 test with the x86 CHR image. This would prove the framework works even though ARM64 doesn't.
- **ARM64 region hunting:** Determine which OCI regions reliably have A1.Flex capacity for free tier. Candidates: us-ashburn-1, us-phoenix-1, eu-frankfurt-1. May need a second account to test (region is permanent).
- **PAR (pre-authenticated request) sharing:** Can we create public PARs so users import from our bucket instead of uploading to theirs?
- **Image capabilities API:** Investigate programmatically disabling BIOS boot mode (currently done manually in console)
- **QEMU local testing harness:** Boot qcow2 locally before uploading to cloud (like mikropkl)
- **RouterOS license automation:** Trial activation via REST API post-boot
- **Monitoring/health check:** Periodic ping or REST check for deployed instances
- **Console output as disk image modification:** Instead of serial console, could we mount the ext4 partition and inject an `.rsc` autorun script? Would avoid the interactive console entirely but adds Linux-only dependency.
- **Performance benchmarking:** Compare ARM64 vs x86 CHR throughput on OCI (once ARM64 is available)

## Known Technical Debt

- ~~`console.ts` has a 45-second hardcoded boot wait~~ → Fixed: smart boot wait with periodic Enter + prompt detection (9caba26)
- `provision.ts` generates RouterOS commands as strings — could use a structured .rsc builder
- ~~Error handling in CLI could be more user-friendly~~ → Fixed: actionable hints for common OCI errors (9caba26)
- ~~No cleanup on provision failure~~ → Fixed: `--cleanup-on-failure` terminates instance on error (9caba26)
- Download uses `curl` fallback for large files (Bun.write bug) — revisit when Bun fixes streaming writes
