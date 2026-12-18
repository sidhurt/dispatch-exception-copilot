#!/bin/bash
# First-boot script for a fresh Ubuntu server: installs Docker and starts the demo on port 80.
# Baseline mode, so no API key is on the machine.
set -euo pipefail
apt-get update
apt-get install -y docker.io docker-compose-v2 git
git clone --depth 1 https://github.com/sidhurt/dispatch-exception-copilot.git /opt/copilot
cd /opt/copilot
WEB_PORT=80 docker compose up --build -d
