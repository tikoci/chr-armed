# chr-armed — ARM64 CHR Images for Oracle Cloud

## What This Is

Build, convert, and publish MikroTik RouterOS CHR ARM64 images — primarily targeting Oracle Cloud Infrastructure (OCI) "Always Free" Ampere A1.Flex instances, with QCOW2 images also published to GitHub Releases for general use. Combines image conversion from [tikoci/fat-chr](https://github.com/tikoci/fat-chr) with declarative VM support from [tikoci/mikropkl](https://github.com/tikoci/mikropkl), adding Oracle Cloud provisioning automation and a Pico CSS documentation site.

## Tech Stack

- **Runtime:** Bun (TypeScript, `.ts` extensions)
- **Linter/Formatter:** Biome
- **Orchestration:** Makefile (primary), `package.json` scripts (secondary)
- **CI/CD:** GitHub Actions — should largely defer to `make` targets
- **Docs site:** GitHub Pages, Pico CSS v2 semantic HTML, client-side SPA
- **Image tools:** `qemu-img`, `qemu-nbd` (Linux), `losetup`/`mount` (Linux)
- **Cloud CLI:** Oracle Cloud CLI (`oci`) + OCI TypeScript SDK for Bun scripts
- **Experiments:** Python or other languages acceptable in `Lab/`; core code must be TypeScript/Bun

## Build & Test Commands

```bash
make                    # Full build: download → convert → qcow2
make CHR_VERSION=stable # Build for specific channel (stable|long-term|testing|development)
make convert            # Image conversion only (raw → qcow2)
make upload             # Upload qcow2 to Oracle bucket
make provision          # Full Oracle workflow: upload → import → configure image
make clean              # Remove build artifacts (preserve download cache)
make distclean          # Remove everything including cache

bun test                # All tests
bun test --filter <pattern>  # Single test file or pattern
bun run lint            # Biome check
bun run fmt             # Biome format

make test-integration   # Oracle Cloud integration tests (requires .env credentials)
```

## Architecture

### Image Pipeline

```
MikroTik download server
  ↓ (wget/curl, cached by version)
chr-<ver>-arm64.img.zip
  ↓ (unzip)
chr-<ver>-arm64.img (raw)
  ↓ (qemu-img convert -f raw -O qcow2)
chr-<ver>-arm64.qcow2
  ↓                          ↓
GitHub Releases           Oracle Object Storage bucket
                             ↓ (oci compute image import)
                          OCI Custom Image (QCOW2, paravirtualized, UEFI-only)
                             ↓ (oci compute instance launch, shape A1.Flex)
                          Running CHR instance
```

### Oracle Cloud Provisioning Steps (What We're Automating)

These manual steps are proven to work — our scripts automate them:

1. Convert raw → qcow2 via `qemu-img convert -f raw -O qcow2`
2. Create Object Storage bucket (or reuse existing)
3. Upload qcow2 to bucket
4. Import as custom image: select QCOW2 format + Paravirtualized mode
5. Edit image: restrict shape to `VM.Standard.A1.Flex` only
6. Edit image capabilities: unselect BIOS (UEFI only)
7. Launch instance from custom image on Ampere shape

**OCI CLI equivalents:**
```bash
oci os bucket create --name chr-images --compartment-id $COMPARTMENT_ID
oci os object put --bucket-name chr-images --file chr-7.x-arm64.qcow2
oci compute image import from-object \
  --compartment-id $COMPARTMENT_ID \
  --display-name "CHR-7.x-arm64" \
  --source-image-type QCOW2 \
  --launch-mode PARAVIRTUALIZED \
  --bucket-name chr-images \
  --object-name chr-7.x-arm64.qcow2
```

### Build Versioning

Builds track all four RouterOS release channels. Use `routeros_current_versions` MCP tool to get latest version numbers. Each new RouterOS version triggers a new build → publish to Oracle bucket + GitHub Release.

## RouterOS CHR on ARM64 — Key Facts

- **Kernel:** Linux 5.6.3, EFI stub boot (no initramfs)
- **Userland:** MikroTik proprietary `nova` — **NOT GNU/Linux** (no bash, no coreutils, no apt, no FHS)
- **Default credentials:** `admin` / (empty password) — must be changed on first login
- **Disk:** 128 MiB hybrid GPT+MBR, Partition 1 = FAT16 EFI, Partition 2 = ext4 root
- **ARM64 image:** Standard FAT16 EFI system partition → UEFI-bootable natively (unlike x86 which needs fat-chr repackaging)
- **Ports:** 80 (WebFig/REST), 22 (SSH), 8728 (API), 8291 (WinBox)
- **REST API:** `http://<ip>/rest/` with HTTP basic auth
- **Licensing:** Free tier = 1 Mb/s cap forever; trial = 60 days full speed; perpetual licenses $45–$250
- **VirtIO on aarch64:** Must use explicit `-device virtio-blk-pci`, **NOT** `if=virtio` (causes MMIO stall)

## Conventions

### Three-File Documentation Pattern

Following tikoci convention from rosetta and mikropkl:

| File | Purpose | Update frequency |
|------|---------|-----------------|
| `CLAUDE.md` | What it is, how it works, architecture | When architecture changes |
| `DESIGN.md` | Why decisions were made, alternatives considered | When making design decisions |
| `BACKLOG.md` | Future work, ideas, parked items | Whenever ideas come up |

### Agentic Memory Practices

This project is primarily developed by AI agents with human review:

- **Git commits:** Write detailed, high-quality commit messages summarizing what was done and why — future agents use `git log` to reconstruct context
- **Write it down:** When you discover something (a gotcha, a workaround, an Oracle Cloud quirk), record it in the appropriate file (DESIGN.md for decisions, BACKLOG.md for ideas, CLAUDE.md for architecture)
- **Lab/ experiments:** Put investigative work in `Lab/<topic>/` with a `NOTES.md`. Graduate proven solutions to production code
- **Capture failures:** Document what didn't work and why — this prevents future agents from repeating failed approaches

### Code Style

- TypeScript with Bun APIs (not Node.js polyfills where Bun natives exist)
- Biome for linting and formatting — run `bun run lint` before committing
- Prefer `Bun.spawn()` over `child_process` for shell commands
- Use `Bun.$` shell template literals for simple commands
- Environment variables for credentials (`.env` locally, GitHub Org Secrets in CI)

### Makefile Patterns

- Makefile is the primary orchestrator — GitHub Actions should call `make` targets
- Use `?=` for env-overridable defaults
- Pattern rules for download/convert/cache (see mikropkl for reference)
- Cache downloaded images by version to avoid redundant downloads across rebuilds
- `.PHONY` for all non-file targets

### Oracle Cloud Credentials

- **Local:** `.env` file (git-ignored) with OCI config
- **CI:** GitHub Organization Secrets
- **Account:** `tikoci.repos@gmail.com`, account ID `tikoci`
- **Key values:** `OCI_TENANCY_OCID`, `OCI_USER_OCID`, `OCI_FINGERPRINT`, `OCI_PRIVATE_KEY`, `OCI_REGION`, `OCI_COMPARTMENT_ID`

## MCP Tools Available

The `rosetta` MCP server provides RouterOS documentation search — use it for any RouterOS questions:
- `routeros_search` — full-text doc search (start here)
- `routeros_get_page` — read a specific doc page
- `routeros_current_versions` — get latest RouterOS version numbers for each channel
- `routeros_device_lookup` — hardware specs
- `routeros_search_properties` — find command properties
- `routeros_command_tree` — browse command hierarchy

## Risks & Unknowns

### Resolved ✅

- ~~OCI SDK for Bun~~ — Decided against. Raw REST API with manual request signing works. See `src/oracle/auth.ts`.
- ~~No cloud-init~~ — Solved via OCI serial console with prompt-detection-based first-boot flow. See `src/oracle/console.ts` and `OCI.md`.
- ~~Image capabilities API~~ — Shape compatibility works via REST API. BIOS unselect not yet automated but not blocking.

### Active ⚠️

- **ARM64 capacity:** A1.Flex "Out of host capacity" in us-sanjose-1. x86 E2.1.Micro is the testing fallback.
- **Bucket public access:** Unknown whether PARs enable cross-tenancy image sharing.
- **SSH key via console:** Long key strings may hit serial terminal line buffer limits — untested.
- **Free tier limits:** A1.Flex: 4 OCPUs + 24 GB RAM total. E2.1.Micro: 2 instances. CHR needs minimal resources.

### Hard-Won Lessons (See Also: `.github/skills/oci-chr-provisioning.md`)

- Use `\r` not `\r\n` on serial console PTY (see DESIGN.md, commit 6f23295)
- Prompt detection over fixed delays for console interaction
- OCI console SSH requires `ssh-rsa` host key algorithm enabled
- `Bun.write(path, Response)` hangs on files >20MB — use `arrayBuffer()` first
- Fixed shapes reject `shapeConfig` in launch body — only Flex shapes need it
