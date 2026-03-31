# Running CHR on Oracle Cloud Infrastructure

> MikroTik RouterOS CHR on OCI Always Free tier — ARM64 (Ampere A1.Flex) and x86 (E2.1.Micro).

This document captures what we've learned deploying CHR on Oracle Cloud. It's a working scratchpad — verified facts are stated plainly, unknowns are marked with ⚠️. See `git log` for session-level details and `DESIGN.md` for rationale.

## What Works (Verified End-to-End)

**x86 on E2.1.Micro** — fully automated pipeline:
```
download → convert → upload → import → lock security → launch →
serial console → first-boot login → password change → provision user →
set firewall → open ports → REST API responds → cleanup
```

Tested with CHR 7.22.1 on `VM.Standard.E2.1.Micro` in `us-sanjose-1`. The REST API returns:
```json
{ "board-name": "CHR QEMU Standard PC (i440FX + PIIX, 1996)", "version": "7.22.1 (stable)", "architecture-name": "x86_64" }
```

**ARM64 image pipeline** — convert, upload, import, shape-restrict all work. ARM64 image is AVAILABLE with `VM.Standard.A1.Flex` shape. But launching fails with `Out of host capacity` in `us-sanjose-1` (see [ARM64 Capacity](#arm64-capacity-issue) below).

## Prerequisites

| Tool | Install (macOS) | Purpose |
|------|-----------------|---------|
| `oci` CLI | `brew install oci-cli` | Account setup, one-time config |
| `qemu-img` | `brew install qemu` | Raw → QCOW2 conversion |
| `bun` | `brew install oven-sh/bun/bun` | TypeScript runtime |
| SSH key | `ssh-keygen` (if missing) | Serial console authentication |

### OCI Account Setup

```bash
oci setup config
# Accept defaults, choose your region
# Generates: ~/.oci/config, ~/.oci/oci_api_key.pem, ~/.oci/oci_api_key_public.pem
```

Then upload the public key to the OCI Console:
1. Profile → User Settings → API Keys → Add Public Key
2. Paste contents of `~/.oci/oci_api_key_public.pem`

> [!IMPORTANT]
> **Region is permanent.** Choose your home region carefully during account creation. You cannot change it later. For ARM64, avoid regions known to have capacity issues (see below).

### Verify OCI Credentials

```bash
# Quick test — should return your tenancy info
oci iam availability-domain list
```

## Quick Start

```bash
# 1. Build QCOW2 image
make convert CHR_VERSION=stable          # Downloads + converts
make convert CHR_VERSION=stable ARCH=x86 # For x86

# 2. Upload + import to Oracle
make upload CHR_VERSION=stable
make import-image CHR_VERSION=stable

# 3. Setup networking (idempotent)
make setup-network

# 4. Launch + provision securely
export CHR_IMAGE_ID=ocid1.image.oc1...   # from import output
make launch CHR_VERSION=stable
export CHR_INSTANCE_ID=ocid1.instance.oc1...  # from launch output
make provision
```

After provisioning, the instance is accessible with the generated credentials printed to stdout.

## Architecture: ARM64 vs x86

| | ARM64 | x86 |
|---|-------|-----|
| **Shape** | VM.Standard.A1.Flex | VM.Standard.E2.1.Micro |
| **Free tier** | 4 OCPUs / 24GB shared | 2 instances |
| **Image URL** | `chr-{ver}-arm64.img.zip` | `chr-{ver}.img.zip` |
| **Boot** | UEFI native (FAT16 EFI partition) | UEFI native |
| **shapeConfig** | Required (ocpus + memoryInGBs) | Must be omitted |
| **Availability** | Often out of capacity | Generally available |
| **Provisioning code** | Same pipeline | Same pipeline |

> [!NOTE]
> The provisioning code is architecture-agnostic. The same serial console flow, security lifecycle, and RouterOS commands work identically on both. The only differences are shape name and shapeConfig handling in the launch API call.

## The Provisioning Flow

### Why Serial Console?

RouterOS has no cloud-init, no metadata service, and no way to inject configuration at image build time (without modifying the raw disk's ext4 partition). After first boot, it sits at a login prompt with `admin` / (empty password) — **wide open**.

The secure provisioning pattern avoids exposing default credentials:

```
┌─────────────────────────────────────────────────────┐
│ 1. Lock security list (no public ingress)           │
│ 2. Launch instance (has public IP, but unreachable) │
│ 3. Connect via OCI serial console (private SSH)     │
│ 4. Login, change password, create user, set firewall│
│ 5. Open ports on security list                      │
│ 6. Instance is now hardened and accessible           │
└─────────────────────────────────────────────────────┘
```

### RouterOS First-Boot Sequence

RouterOS 7.22+ forces an interactive first-boot flow:

```
MikroTik Login: admin
Password: <empty>

  MMM      MMM       KKK                          TTTTTTTTTTT      KKK
  MMMM    MMMM       KKK                          TTTTTTTTTTT      KKK
  ...banner...

Do you want to see the software license? [Y/n]: n

Change your password (Ctrl-C to skip)
new password> ********
repeat new password> ********

[admin@MikroTik] >
```

Key facts:
- Empty password for "new password" is rejected ("same as old one" error)
- Ctrl-C to skip is shown but unreliable via automated stdin
- Password change is mandatory — you must set a non-empty password

### Serial Console Connection

OCI serial console uses SSH tunneling through OCI's endpoint, completely bypassing the instance's network:

```
ssh -o ProxyCommand='ssh -W %h:%p -p 443 \
  <console-connection-ocid>@instance-console.<region>.oci.oraclecloud.com' \
  <instance-ocid>
```

> [!IMPORTANT]
> Modern OpenSSH (8.8+) disables `ssh-rsa` by default. OCI's console proxy requires it. You must add `-o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa` to **both** the inner ProxyCommand and the outer SSH command.

## Security List Management

Port access is managed via OCI security lists (similar to AWS security groups). The project defines these presets:

| Preset | Ports | Protocol |
|--------|-------|----------|
| `ssh` | 22 | TCP |
| `webfig` | 80, 443 | TCP |
| `winbox` | 8291 | TCP |
| `api` | 8728, 8729 | TCP |

```bash
make open-ports PORTS=ssh,webfig    # Open SSH + WebFig
make close-ports                     # Lock down (egress only)
```

> [!NOTE]
> Security list changes take 10-15 seconds to propagate. Don't test connectivity immediately after opening ports.

## ARM64 Capacity Issue

⚠️ `Out of host capacity` for `VM.Standard.A1.Flex` is a well-known, persistent issue on Oracle's free tier. ARM64 Ampere instances are in very high demand.

**What we know:**
- HTTP 500 with "Out of host capacity" in the error body
- Affects `us-sanjose-1` consistently (our test region)
- Not a transient error — retrying doesn't help if the region is exhausted

**What we don't know:**
- Which regions reliably have ARM64 capacity for free tier
- Whether different availability domains within a region help
- Optimal retry strategy (time-of-day, backoff, etc.)

**Workaround:** Use x86 `E2.1.Micro` for development and testing. The provisioning code is identical — switch to ARM64 when capacity is available or when using a paid account.

⚠️ Region cannot be changed after account creation. If you specifically need ARM64 free tier, research current capacity before choosing your region during signup.

## Known Gotchas

### `\r` not `\r\n` on Serial Console

On a serial console PTY, `\r\n` sends TWO line endings. The `\r` submits, then `\n` submits again (empty). This silently breaks password prompts. Always use `\r` alone when sending input to the serial console. See commit `6f23295` for the full debugging story.

### `Bun.write(path, Response)` Hangs on Large Files

As of Bun 1.3.x, `Bun.write(path, fetchResponse)` hangs on files >20MB. Workaround: buffer the response first with `await response.arrayBuffer()`, then write the buffer.

### Fixed Shapes Don't Accept shapeConfig

`VM.Standard.E2.1.Micro` is a fixed shape. Including `shapeConfig` (ocpus, memoryInGBs) in the launch request causes a 400 error. Only include `shapeConfig` for Flex/Generic shapes.

### MikroTik x86 Zip Naming

ARM64 zips contain `chr-7.22.1-arm64.img`. x86 zips contain `chr-7.22.1.img` (no arch suffix). The unzip/rename step must account for this difference.

### RouterOS Firewall vs OCI Security List

Both filter traffic independently. If the OCI security list allows port 80 but RouterOS firewall drops it, the connection still fails. Our provisioning script sets both: firewall accept rules for management ports + OCI security list openings.

## What We Haven't Tested Yet

- ⚠️ `/user ssh-keys add` via serial console with long key strings (line buffering limits unknown)
- ⚠️ ARM64 A1.Flex launch (image ready, capacity unavailable)
- ⚠️ Cross-tenancy image sharing via PARs (pre-authenticated requests)
- ⚠️ Programmatically disabling BIOS boot mode via OCI API
- ⚠️ CHR performance comparison: ARM64 vs x86 on OCI
- ⚠️ Oracle Cloud instance metadata service integration with RouterOS
- ⚠️ GitHub Actions integration (builds, publishes)

## References

- [OCI Serial Console docs](https://docs.oracle.com/en-us/iaas/Content/Compute/References/serialconsole.htm)
- [OCI API Request Signing](https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm)
- [OCI Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [MikroTik CHR Downloads](https://mikrotik.com/download)
- Commit history: `git log --oneline` for detailed session notes
