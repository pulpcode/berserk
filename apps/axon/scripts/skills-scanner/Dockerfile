# Build with apps/axon as context:
#   docker build -f scripts/skills-scanner/Dockerfile -t axon-skill-scanner:semgrep-1.182.0 .
ARG RUNTIME_IMAGE=axon-file-runtime:java17-1
FROM ${RUNTIME_IMAGE}
USER root
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" semgrep==1.182.0 \
    && mkdir -p /input /rules /opt/axon-scanner
COPY fixtures/skill-scanning/rules.yaml /opt/axon-scanner/rules.yaml
RUN chmod 0555 /opt/axon-scanner && chmod 0444 /opt/axon-scanner/rules.yaml
ENV HOME=/tmp LANG=C.UTF-8 SEMGREP_SEND_METRICS=off SEMGREP_ENABLE_VERSION_CHECK=0
WORKDIR /input
USER 1000:1000
