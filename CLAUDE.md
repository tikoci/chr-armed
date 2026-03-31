# chr-armed

> ARM64 CHR image builder for Oracle Cloud and general QCOW2 distribution.

## Three-File Convention

| File | Purpose |
|------|---------|
| `CLAUDE.md` | What it is, how it works (this file) |
| `DESIGN.md` | Why decisions were made, alternatives rejected |
| `BACKLOG.md` | Future work, ideas, experiments to try |

Update the appropriate file whenever you learn something — don't let knowledge stay only in chat context.

## Project Purpose

Automate the end-to-end workflow for running MikroTik RouterOS CHR on Oracle Cloud ARM64 (Ampere A1.Flex) instances:

1. **Convert** MikroTik's official ARM64 raw images to QCOW2
2. **Publish** QCOW2 images to Oracle Object Storage bucket + GitHub Releases
3. **Provision** Oracle Cloud custom images and instances via CLI scripts
4. **Document** the process with a Pico CSS GitHub Pages site

### Relationship to Other tikoci Projects

- **tikoci/fat-chr:** Disk image conversion techniques (qemu-img, qemu-nbd, losetup, fdisk). chr-armed inherits the raw→qcow2 pattern but skips the EFI partition rewrite — ARM64 images are already UEFI-bootable with FAT16 EFI natively.
- **tikoci/mikropkl:** Declarative CHR VM builder (Pkl + Make). chr-armed borrows the Makefile two-phase pattern and image caching strategy, but uses Bun/TypeScript instead of Pkl for Oracle Cloud automation.
- **tikoci/rosetta:** MCP server for RouterOS docs. Available as a tool for agents working in this repo.
- **tikoci/routeros-skills:** Copilot skills for RouterOS knowledge. The `routeros-qemu-chr` skill is directly relevant.

## Architecture

### Directory Layout

```
chr-armed/
├── CLAUDE.md, DESIGN.md, BACKLOG.md, OCI.md
├── Makefile                    # Primary orchestrator
├── package.json                # Bun scripts, dependencies
├── biome.json                  # Linter/formatter config
├── src/
│   ├── cli.ts                  # CLI dispatcher (all commands)
│   ├── convert.ts              # Image download + raw→qcow2 conversion
│   ├── provision.ts            # RouterOS config orchestrator
│   ├── versions.ts             # Version channel resolution + arch support
│   └── oracle/
│       ├── auth.ts             # OCI request signing (RSA-SHA256)
│       ├── bucket.ts           # Object Storage operations
│       ├── console.ts          # Serial console SSH + first-boot flow
│       ├── image.ts            # Custom image import + shape config
│       ├── instance.ts         # Instance launch + management
│       ├── network.ts          # VCN/subnet/IGW/security list lifecycle
│       └── index.ts            # Re-exports
├── scripts/
│   ├── test-provision.ts       # E2E provisioning test
│   └── test-oci-connection.ts  # OCI API connectivity test
├── test/
│   ├── convert.test.ts         # Unit: image conversion
│   ├── oracle.test.ts          # Unit: OCI API signing
│   ├── versions.test.ts        # Unit: version resolution
│   └── integration/
│       └── oracle.test.ts      # Integration: real OCI operations
├── site/                       # GitHub Pages (Pico CSS)
│   └── index.html
├── Lab/                        # Experiments (git-tracked scripts, git-ignored artifacts)
└── .github/
    ├── copilot-instructions.md
    ├── skills/
    │   └── oci-chr-provisioning.md  # Copilot skill: OCI+CHR patterns
    └── workflows/
        └── test.yaml           # CI (lint + unit tests)
```

### Image Pipeline

MikroTik publishes ARM64 CHR as `.img.zip` (raw disk image). Unlike x86, the ARM64 image already has a proper FAT16 EFI system partition — no fat-chr repackaging needed. We just need raw→qcow2 conversion:

```
https://download.mikrotik.com/routeros/<ver>/chr-<ver>-arm64.img.zip
  → unzip → chr-<ver>-arm64.img (raw, 128 MiB, GPT+MBR hybrid)
  → qemu-img convert -f raw -O qcow2 → chr-<ver>-arm64.qcow2
  → publish to: GitHub Release (tag: v<ver>) + Oracle Object Storage
```

### Oracle Cloud Workflow

**Bucket setup** (one-time):
- Create compartment or use root compartment
- Create Object Storage bucket `chr-images`
- Configure pre-authenticated requests (PARs) or IAM policies for cross-tenancy access
- Store credentials in `.env` (local) or GitHub Org Secrets (CI)

**Per-version publish** (automated):
1. Upload qcow2 to bucket
2. Import as custom image (QCOW2 format, paravirtualized, UEFI-only)
3. Restrict image shape compatibility to `VM.Standard.A1.Flex`
4. Disable BIOS boot (UEFI only)

**End-user provisioning** (automated via `make provision`):
1. Lock security list (no public ingress during boot)
2. Launch instance from custom image
3. Connect via OCI serial console (private SSH, no public network)
4. Handle RouterOS first-boot (login, license, password change)
5. Configure user, SSH key, firewall via console commands
6. Open requested ports on security list
7. CHR is hardened and accessible with generated credentials

## Key Technical Details

### Oracle Cloud Terminology (AWS Equivalents)

| OCI Term | AWS Equivalent | Notes |
|----------|---------------|-------|
| Tenancy | Account | Top-level container |
| Compartment | (no direct equivalent) | Resource grouping within tenancy |
| OCID | ARN | Resource identifier (`ocid1.xxx.oc1..xxxxx`) |
| Object Storage Bucket | S3 Bucket | |
| Custom Image | AMI | Imported from QCOW2/VMDK |
| Shape | Instance Type | `VM.Standard.A1.Flex` = Ampere ARM64 |
| VNIC | ENI | Virtual network interface |
| VCN | VPC | Virtual cloud network |
| PAR | Pre-signed URL | Pre-authenticated request for object access |

### RouterOS CHR ARM64 Specifics

- Download URL pattern: `https://download.mikrotik.com/routeros/{version}/chr-{version}-arm64.img.zip`
- Image is 128 MiB raw disk, hybrid GPT+MBR
- Partition 1: FAT16 EFI system partition (kernel as EFI stub)
- Partition 2: ext4 root (RouterOS nova filesystem)
- Boots via UEFI natively on ARM64 — no SeaBIOS, no repackaging needed
- VirtIO: must use PCI transport (`virtio-blk-pci`), not MMIO (`if=virtio`)
- RouterOS version channels: stable, long-term, testing, development
- Use `routeros_current_versions` MCP tool to get latest version per channel

## Development Patterns

- **Makefile first:** All build/test/deploy operations should have `make` targets. GitHub Actions calls `make`, not raw commands.
- **Bun for logic:** TypeScript scripts handle Oracle API calls, version resolution, and complex logic. Make calls `bun run` for these.
- **Cache downloads:** Store downloaded images by version hash to avoid redundant downloads. `make clean` preserves cache; `make distclean` removes it.
- **Test locally with `.env`:** Oracle credentials in `.env` (git-ignored). Same scripts work in CI with GitHub Org Secrets.
- **Fail loudly:** Scripts should validate prerequisites (qemu-img installed, OCI credentials present, bucket accessible) before proceeding.
