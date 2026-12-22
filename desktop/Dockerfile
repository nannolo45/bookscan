# Bookscan processing server. Builds for x86-64 and ARM64 (e.g. UGREEN DH4300 Plus).
FROM ubuntu:24.04

ARG WITH_DOCLING=true
# Claude Code (the official `claude` program) so the server can read pages with your own Claude plan.
ARG WITH_CLAUDE_CODE=true
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PATH=/opt/venv/bin:$PATH \
    BOOKSCAN_DATA=/data \
    BOOKSCAN_NO_BROWSER=1 \
    HOME=/data \
    HF_HOME=/data/models \
    OMP_NUM_THREADS=4 \
    DISABLE_AUTOUPDATER=1

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-venv ca-certificates curl \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-ita tesseract-ocr-osd \
        libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv

# The standalone Claude Code binary from its npm platform package (sign-in is kept in /data/.claude).
RUN if [ "$WITH_CLAUDE_CODE" = "true" ]; then \
      arch=$([ "${TARGETARCH:-$(dpkg --print-architecture)}" = arm64 ] && echo arm64 || echo x64) \
      && v=$(curl -fsSL https://registry.npmjs.org/@anthropic-ai/claude-code/latest | python3 -c 'import json,sys;print(json.load(sys.stdin)["version"])') \
      && curl -fsSL "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-$arch/-/claude-code-linux-$arch-$v.tgz" \
         | tar xz -C /tmp package/claude \
      && install -m 755 /tmp/package/claude /usr/local/bin/claude && rm -rf /tmp/package \
      && claude --version ; \
    fi

WORKDIR /app
COPY pyproject.toml README.md ./
COPY bookscan ./bookscan
RUN pip install . \
 && if [ "$WITH_DOCLING" = "true" ]; then \
      pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu \
      && pip install docling ; \
    fi

LABEL org.opencontainers.image.source="https://github.com/nannolo45/bookscan"
VOLUME /data
EXPOSE 8765
CMD ["bookscan-server"]
