# chr-armed

Deploy [MikroTik RouterOS CHR](https://help.mikrotik.com/docs/spaces/ROS/pages/18350234/Cloud+Hosted+Router+CHR) on Oracle Cloud Infrastructure — ARM64 and x86, free tier compatible.

Handles the full lifecycle: download → convert → upload → import → network → launch → configure → connect. RouterOS is provisioned securely via OCI serial console _before_ any ports are opened to the internet.

## Quick Start

### 1. Prerequisites

**Tools** (install once):

```bash
# Bun runtime (required — uses Bun-specific APIs)
curl -fsSL https://bun.sh/install | bash

# QEMU tools (for image conversion)
brew install qemu        # macOS
# apt install qemu-utils # Linux

# Oracle Cloud CLI (for account setup only)
brew install oci-cli     # macOS
# pip install oci-cli    # Linux/pip
```

**Oracle Cloud account** — [sign up for free](https://www.oracle.com/cloud/free/). The Always Free tier includes:
- **ARM64**: 4 OCPUs + 24 GB RAM (Ampere A1.Flex) — enough for 4 CHR instances
- **x86**: 2 instances (AMD E2.1.Micro, 1 GB RAM each)

> **Region matters for ARM64.** Your home region is permanent and determines free-tier capacity. Regions with 3 availability domains have better ARM64 availability: `us-ashburn-1`, `us-phoenix-1`, `eu-frankfurt-1`. Single-AD regions like `us-sanjose-1` are often fully allocated. See [OCI.md](OCI.md) for details.

### 2. Configure OCI Credentials

```bash
oci setup config
```

Accept all defaults. When prompted:
- **User OCID / Tenancy OCID** — find these in OCI Console → Profile → Tenancy/User
- **Region** — enter your home region (e.g., `us-ashburn-1`)
- **Generate API key** — Yes (creates `~/.oci/oci_api_key.pem`)
- **Passphrase** — "N/A" for no passphrase (required for chr-armed to use it)

Then **upload the public key** to OCI: Profile → API Keys → Add API Key → Paste Public Key. The key is at `~/.oci/oci_api_key_public.pem`.

> chr-armed reuses your OCI API key for SSH authentication — no separate `~/.ssh` key needed (though it will use one if present).

### 3. Deploy CHR

```bash
# Download, convert, upload, and import a CHR image
bunx chr-armed convert stable --arch=arm64
bunx chr-armed upload stable --arch=arm64
bunx chr-armed import stable --arch=arm64

# Set up OCI networking (VCN, subnet, security list, internet gateway)
bunx chr-armed setup-network

# Launch an instance (save the image OCID from import output)
CHR_IMAGE_ID=ocid1.image... bunx chr-armed launch stable --arch=arm64

# Provision RouterOS securely via serial console
CHR_INSTANCE_ID=ocid1.instance... bunx chr-armed provision --ports=ssh,webfig,api

# Connect
CHR_INSTANCE_ID=ocid1.instance... bunx chr-armed ssh
```

For x86, replace `--arch=arm64` with `--arch=x86`. The x86 free-tier shape (E2.1.Micro) is usually available immediately.

## What Happens During Provisioning

1. **Security list locked** — all public ingress blocked
2. **Serial console connects** — SSH tunnel to instance via OCI console service (no network needed)
3. **First-boot flow** — accepts license, sets admin password
4. **Configuration applied** — creates user, adds SSH key, sets firewall rules, disables default admin
5. **Ports opened** — only after RouterOS is hardened

Your instance is never exposed to the internet with default credentials.

## Commands

Run `bunx chr-armed help` for the full reference, or `bunx chr-armed docs` to view the detailed setup guide.

| Command | Description |
|---------|-------------|
| `help` | Show command reference |
| `docs` | View OCI setup guide in terminal |
| `version <channel>` | Show latest CHR version |
| `convert <channel>` | Download and convert CHR to QCOW2 |
| `upload <channel>` | Upload QCOW2 to OCI Object Storage |
| `import <channel>` | Import image into OCI Compute |
| `setup-network` | Create VCN, subnet, internet gateway |
| `teardown-network` | Delete network resources |
| `launch <channel>` | Launch a CHR instance |
| `provision` | Configure RouterOS via serial console |
| `open-ports` | Open firewall ports |
| `close-ports` | Lock down all ports |
| `terminate [ocid]` | Terminate an instance |
| `ssh [ocid]` | SSH into an instance |

**Channels**: `stable`, `long-term`, `testing`, `development`

**Port presets**: `ssh` (22), `webfig` (80, 443), `winbox` (8291), `api` (8728, 8729)

## Architecture

- **Zero dependencies** — no OCI SDK, no npm packages. Uses OCI REST API directly with request signing.
- **Bun runtime** — required for `Bun.spawn`, `Bun.sleep`, `Bun.CryptoHasher`. Not compatible with Node.js/npx.
- **Serial console provisioning** — configures RouterOS over SSH-tunneled serial console, not cloud-init or network.

See [DESIGN.md](DESIGN.md) for architectural decisions and [OCI.md](OCI.md) for the complete OCI setup reference.

## Troubleshooting

**"Out of host capacity"** — ARM64 A1.Flex is heavily oversubscribed on free tier in some regions. Try off-peak hours or a region with 3 ADs. x86 E2.1.Micro is usually available. See [OCI.md](OCI.md#arm64-capacity).

**"NotAuthenticated" / 401** — Check `~/.oci/config` has the correct `key_file` path and the public key is uploaded to OCI Console → API Keys.

**Serial console hangs** — The OCI console service requires `ssh-rsa` algorithm support. chr-armed handles this automatically, but if using custom SSH configs, ensure `HostKeyAlgorithms=+ssh-rsa` is set.

**Provisioning "passwords do not match"** — This was a known issue with `\r\n` line endings on serial PTY (fixed in v0.1.0). Ensure you're using the latest version.

## License

MIT
