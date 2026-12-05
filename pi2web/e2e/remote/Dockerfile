# The two machines of the remote E2E test (e2e/remote.test.ts): an
# orchestrator and a remote PC. Only the system's tools are in the image; the
# test mounts Node.js and pi from the machine it runs on, the orchestrator
# also this repository. The runner reaches the PC only as install-runner.sh.
FROM ubuntu:24.04
RUN apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      bubblewrap ca-certificates git iproute2 iputils-ping procps wireguard-go wireguard-tools \
 && rm -rf /var/lib/apt/lists/*
