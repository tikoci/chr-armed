# OCI Setup Guide for chr-armed

> Complete reference for deploying MikroTik RouterOS CHR on Oracle Cloud Infrastructure.
> For the quick path, see [README.md](README.md).

## Table of Contents

- [Account Setup](#account-setup)
- [OCI CLI Installation](#oci-cli-installation)
- [Credential Configuration](#credential-configuration)
- [Architecture: ARM64 vs x86](#architecture-arm64-vs-x86)
- [Step-by-Step Deployment](#step-by-step-deployment)
- [How Provisioning Works](#how-provisioning-works)
- [Security Model](#security-model)
- [ARM64 Capacity](#arm64-capacity)
- [Verified Results](#verified-results)
- [Known Gotchas](#known-gotchas)
- [What We Haven't Tested Yet](#what-we-havent-tested-yet)
- [References](#references)

## Account Setup

### Create an Oracle Cloud Free Tier Account

1. Go to [oracle.com/cloud/free](https://www.oracle.com/cloud/free/) and sign up
2. **Choose your home region carefully** — it's permanent and determines free-tier capacity

> [!IMPORTANT]
> **Region is permanent.** You cannot change your home region after account creation. Always Free resources (A1.Flex, E2.1.Micro) can only be created in your home region.

### Recommended Regions

For ARM64 (A1.Flex), prefer regions with **3 availability domains** — they have more capacity:

| Region | ADs | ARM64 Availability | Notes |
|--------|-----|-------------------|-------|
| `us-ashburn-1` | 3 | Good | Largest US region |
| `us-phoenix-1` | 3 | Good | |
| `eu-frankfurt-1` | 3 | Good | Largest EU region |
| `us-sanjose-1` | 1 | Poor | Consistently out of capacity (tested March 2026) |

For x86 only (E2.1.Micro), any region works — capacity is generally available.

### Free Tier Limits

| Resource | ARM64 (A1.Flex) | x86 (E2.1.Micro) |
|----------|----------------|-------------------|
| **Instances** | Up to 4 (shared across 4 OCPUs + 24 GB) | 2 instances |
| **RAM** | 24 GB total (min 1 GB per instance) | 1 GB per instance |
| **OCPUs** | 4 total (min 1 per instance) | 1/8 OCPU per instance |
| **Storage** | 200 GB total boot volume | Included |
| **Network** | 1 VCN, 2 subnets, 1 IGW | Same |

## OCI CLI Installation

The `oci` CLI is only needed for initial credential setup. chr-armed uses the OCI REST API directly — it doesn't shell out to `oci` at runtime.

### macOS

```bash
brew install oci-cli
```

### Linux / pip

```bash
pip install oci-cli
# or
bash -c "$(curl -L https://raw.githubusercontent.com/oracle/oci-cli/master/scripts/install/install.sh)"
```

### Verify Installation

```bash
oci --version
```

## Credential Configuration

### Run `oci setup config`

```bash
oci setup config
```

This interactive wizard creates `~/.oci/config` and an API signing key pair. Here's what to enter at each prompt:

| Prompt | What to Enter | Where to Find It |
|--------|--------------|-----------------|
| Config location | Press Enter (default: `~/.oci/config`) | |
| User OCID | `ocid1.user.oc1..aaa...` | OCI Console → Profile → My Profile → OCID |
| Tenancy OCID | `ocid1.tenancy.oc1..aaa...` | OCI Console → Profile → Tenancy → OCID |
| Region | Your home region name (e.g., `us-ashburn-1`) | Shown in OCI Console top bar |
| Generate new key pair | `Y` (yes) | |
| Keys directory | Press Enter (default: `~/.oci`) | |
| Key name | Press Enter (default: `oci_api_key`) | |
| Passphrase | `N/A` (no passphrase) | **Must be empty** for chr-armed to use it |

This creates three files:
- `~/.oci/config` — API configuration
- `~/.oci/oci_api_key.pem` — RSA private key (used for API signing AND SSH)
- `~/.oci/oci_api_key_public.pem` — RSA public key

### Fix the Config File

> [!NOTE]
> `oci setup config` may write a placeholder for `key_file`. Verify it points to the actual key:

```bash
cat ~/.oci/config
```

The `key_file` line should read:
```
key_file=~/.oci/oci_api_key.pem
```

If it says `<path to your private keyfile>`, edit it:
```bash
# Fix the key_file path
sed -i '' 's|key_file=.*|key_file=~/.oci/oci_api_key.pem|' ~/.oci/config  # macOS
```

### Upload Public Key to OCI

The API signing key must be registered with your OCI user:

1. Go to **OCI Console** → Profile (top right) → **My Profile**
2. Scroll to **API Keys** → **Add API Key**
3. Select **Paste a public key**
4. Paste the contents of `~/.oci/oci_api_key_public.pem`:
   ```bash
   cat ~/.oci/oci_api_key_public.pem
   ```
5. Click **Add**

### Verify Credentials

```bash
# Should list your availability domains (confirms auth works)
oci iam availability-domain list
```

If this returns JSON with availability domain names, your credentials are working.

### How chr-armed Uses Your OCI Key

chr-armed reuses your OCI API key (`~/.oci/oci_api_key.pem`) for two purposes:

1. **API request signing** — authenticates all OCI REST API calls
2. **SSH authentication** — used for serial console connections and RouterOS SSH login

This means you don't need a separate `~/.ssh/id_rsa` key — though chr-armed will use one if present (checked first).

## Architecture: ARM64 vs x86

| | ARM64 | x86 |
|---|-------|-----|
| **OCI Shape** | `VM.Standard.A1.Flex` | `VM.Standard.E2.1.Micro` |
| **Free tier** | 4 OCPUs / 24 GB shared | 2 instances, 1 GB each |
| **CHR image URL** | `chr-{ver}-arm64.img.zip` | `chr-{ver}.img.zip` |
| **shapeConfig** | Required (`ocpus` + `memoryInGBs`) | Must be omitted |
| **Availability** | Often oversubscribed | Generally available |
| **Provisioning** | Same code path | Same code path |

> [!NOTE]
> The provisioning pipeline is architecture-agnostic. The only differences are the download URL, shape name, and whether `shapeConfig` is included in the launch API call. All serial console, first-boot, and firewall logic is identical.

## Step-by-Step Deployment

### Step 1: Convert Image

Download the official MikroTik CHR image and convert from raw to QCOW2:

```bash
bunx chr-armed convert stable --arch=arm64
# Output: Machines/chr-7.22.1-arm64.qcow2

bunx chr-armed convert stable --arch=x86
# Output: Machines/chr-7.22.1.qcow2
```

The `stable` channel is recommended. Other options: `long-term`, `testing`, `development`.

### Step 2: Upload to Object Storage

```bash
bunx chr-armed upload stable --arch=arm64
```

Creates bucket `chr-images` (if needed) and uploads the QCOW2 file.

### Step 3: Import as Compute Image

```bash
bunx chr-armed import stable --arch=arm64
```

Imports the QCOW2 as an OCI custom image. This takes 2-5 minutes. Saves the image OCID — you'll need it for launch:

```
Image imported: ocid1.image.oc1.us-ashburn-1.aaa... (IMPORTING)
Waiting for image to become AVAILABLE...
✓ Image available: ocid1.image.oc1.us-ashburn-1.aaa...
```

### Step 4: Setup Network

```bash
bunx chr-armed setup-network
```

Creates (idempotently):
- VCN (`chr-vcn`, 10.0.0.0/16)
- Subnet (`chr-subnet`, 10.0.0.0/24, public)
- Internet Gateway
- Route Table (default route → IGW)
- Security List (initially allows all management ports)

### Step 5: Launch Instance

```bash
export CHR_IMAGE_ID=ocid1.image.oc1...  # from Step 3 output
bunx chr-armed launch stable --arch=arm64
```

Output includes the instance OCID and public IP:
```
Instance running: ocid1.instance.oc1.us-ashburn-1.aaa...
Public IP: 129.146.x.x
```

### Step 6: Provision (Secure First-Boot)

```bash
export CHR_INSTANCE_ID=ocid1.instance.oc1...  # from Step 5 output
bunx chr-armed provision --ports=ssh,webfig,api
```

This handles the entire first-boot flow via serial console:
- Locks security list (blocks all public traffic)
- Connects via OCI serial console SSH tunnel
- Logs in as admin, changes password
- Creates a management user with SSH key
- Sets firewall rules
- Opens requested ports
- Prints credentials to stdout

### Step 7: Connect

```bash
# SSH using the provisioned user
CHR_INSTANCE_ID=ocid1.instance.oc1... bunx chr-armed ssh

# Or manually:
ssh -i ~/.oci/oci_api_key.pem chr@<public-ip>
```

## How Provisioning Works

### Why Not Cloud-Init?

RouterOS has no cloud-init support, no metadata service, and no way to inject configuration at image build time without modifying the raw disk image. After first boot, it presents a login prompt with `admin` / (empty password) — completely open.

### The Serial Console Approach

OCI provides serial console access via SSH tunneling. This bypasses the instance's network entirely — it works even when the security list blocks all traffic.

```
Your Machine                OCI Console Service              Instance
    │                            │                              │
    │ SSH tunnel (port 443) ─────>│                              │
    │                            │ Serial console ──────────────>│
    │                            │                              │
    │ stdin: "admin\r"  ─────────>│ ────────────────────────────>│ Login:
    │                            │                              │ admin
    │ stdout: "Password:" <──────│ <────────────────────────────│
```

### RouterOS First-Boot Sequence (7.22+)

```
Login: admin
Password: <empty>
   ...MikroTik banner...
Do you want to see the software license? [Y/n]: n
new password> ********
repeat new password> ********
[admin@MikroTik] >
```

- Password **cannot** be empty (rejected as "same as old one")
- Ctrl-C to skip is unreliable via automated stdin
- After password change, the CLI prompt appears and commands can be sent

### Prompt Detection (not fixed delays)

chr-armed uses prompt detection with buffer offset tracking rather than fixed `sleep()` delays:

1. After SSH connects, periodic `\r` presses are sent every 5 seconds
2. Each press checks for `Login:` in the buffer (handles 15-120s boot time)
3. After login, each step waits for the expected prompt before continuing
4. Buffer offset tracking prevents re-matching old prompts

## Security Model

### Provisioning Lifecycle

```
1. Lock       ──> No public ingress (security list blocks all inbound)
2. Launch     ──> Instance gets public IP but is unreachable
3. Console    ──> SSH tunnel through OCI (private, not network)
4. Configure  ──> Password, user, SSH key, firewall — all set
5. Open       ──> Only requested ports opened on security list
```

### Port Presets

| Preset | Ports | Protocol | Notes |
|--------|-------|----------|-------|
| `ssh` | 22 | TCP | RouterOS SSH |
| `webfig` | 80, 443 | TCP | Web management UI |
| `winbox` | 8291 | TCP | WinBox management |
| `api` | 8728, 8729 | TCP | RouterOS REST API |

Both the OCI security list and RouterOS firewall are configured — traffic must pass both.

### Managing Ports After Provisioning

```bash
# Open additional ports
bunx chr-armed open-ports --ports=ssh,webfig,winbox,api

# Lock down completely (egress only)
bunx chr-armed close-ports
```

> [!NOTE]
> Security list changes take 10-15 seconds to propagate. Don't test connectivity immediately after changing rules.

## ARM64 Capacity

`Out of host capacity` for `VM.Standard.A1.Flex` is a well-known issue on Oracle's free tier. ARM64 Ampere instances are in very high demand.

### What We've Observed

- **us-sanjose-1**: Consistently unavailable (60+ retry attempts over 1 hour, March 2026)
- Single-AD regions have no fallback — if the one AD is full, you're stuck
- The error is HTTP 500 (not 4xx), which makes automated retry possible
- Upgrading to pay-as-you-go reportedly helps with capacity priority

### Recommendations

- **For development/testing**: Use x86 `E2.1.Micro` — always available, same provisioning code
- **For ARM64 production**: Choose a 3-AD region during account signup
- **Retry strategy**: Try during off-peak hours (early morning UTC, weekends)
- **Upgrade option**: Converting to pay-as-you-go (still free for Always Free shapes) may improve availability

## Verified Results

### x86 E2.1.Micro (Full Pipeline)

```
✓ Image: CHR 7.22.1, VM.Standard.E2.1.Micro, us-sanjose-1
✓ Serial console: first-boot flow, password change, user creation
✓ Firewall: management port accepts before drop-all rule
✓ REST API response:
  { "board-name": "CHR QEMU Standard PC (i440FX + PIIX, 1996)",
    "version": "7.22.1 (stable)", "architecture-name": "x86_64" }
✓ SSH: connected with provisioned user and OCI API key
```

### ARM64 A1.Flex

```
✓ Image conversion: raw → QCOW2 with arm64 naming
✓ Upload: to chr-images bucket
✓ Import: image AVAILABLE with VM.Standard.A1.Flex shape restriction
✗ Launch: "Out of host capacity" in us-sanjose-1 (region issue, not code issue)
⚠️ Provisioning: expected to work (same code path as x86) — untested due to capacity
```

## Known Gotchas

### `\r` Not `\r\n` on Serial Console

On a serial console PTY, `\r\n` sends TWO line endings. The `\r` submits input, then `\n` immediately submits again (empty). This silently breaks password-change prompts — "New passwords do not match!" loop. Always use `\r` alone. This took 3 full instance lifecycle iterations to debug. See commit `6f23295`.

### OCI API Key as SSH Key

The OCI API RSA key (`~/.oci/oci_api_key.pem`) works directly with SSH. chr-armed derives the OpenSSH public key via `ssh-keygen -y -f`. The passphrase must be empty ("N/A" during `oci setup config`) for this to work without an agent.

### ssh-rsa Required for Console

Modern OpenSSH (8.8+) disables `ssh-rsa` by default. OCI's serial console proxy requires it. You must add:
```
-o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa
```
To **both** the outer SSH and the inner ProxyCommand. chr-armed handles this automatically.

### Flex vs Fixed Shapes

`VM.Standard.A1.Flex` requires `shapeConfig` (ocpus + memoryInGBs). `VM.Standard.E2.1.Micro` rejects it. Detection: check if shape name contains `.Flex`.

### Bun.write() Hangs on Large Files

As of Bun 1.3.x, `Bun.write(path, fetchResponse)` hangs on files >20MB. Workaround: buffer the response first with `await response.arrayBuffer()`, then write the buffer.

### RouterOS Firewall vs OCI Security List

Both filter traffic independently. If OCI allows port 80 but RouterOS drops it, the connection fails. chr-armed configures both during provisioning.

### MikroTik Download URL Naming

ARM64: `chr-7.22.1-arm64.img.zip` → contains `chr-7.22.1-arm64.img`
x86: `chr-7.22.1.img.zip` → contains `chr-7.22.1.img` (no arch suffix)

## What We Haven't Tested Yet

- ⚠️ ARM64 A1.Flex full provisioning (image ready, needs capacity)
- ⚠️ `/user ssh-keys add` with very long key strings via serial console
- ⚠️ Cross-tenancy image sharing via PARs (pre-authenticated requests)
- ⚠️ CHR performance benchmarks: ARM64 vs x86 on OCI
- ⚠️ Oracle instance metadata service with RouterOS
- ⚠️ GitHub Actions CI/CD pipeline
- ⚠️ `npx` compatibility (currently Bun-only due to Bun.spawn/Bun.sleep/Bun.CryptoHasher)

## References

- [OCI Serial Console](https://docs.oracle.com/en-us/iaas/Content/Compute/References/serialconsole.htm)
- [OCI API Request Signing](https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm)
- [OCI Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [MikroTik CHR Downloads](https://mikrotik.com/download)
- [MikroTik CHR Documentation](https://help.mikrotik.com/docs/spaces/ROS/pages/18350234/Cloud+Hosted+Router+CHR)
- Project decisions: [DESIGN.md](DESIGN.md)
- Session history: `git log --oneline`
