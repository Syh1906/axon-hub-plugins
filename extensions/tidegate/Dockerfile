# Extend the exact same runtime as the source revision; do not change its
# entrypoint, port, base packages, volumes, or user.
ARG AXON_BASE
FROM ${AXON_BASE}
COPY --chown=65532:65532 --chmod=0755 axonhub /app/axonhub
