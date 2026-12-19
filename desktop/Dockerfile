# Bookscan processing server. Builds for x86-64 and ARM64 (e.g. UGREEN DH4300 Plus).
FROM ubuntu:24.04

ARG WITH_DOCLING=true
ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PATH=/opt/venv/bin:$PATH \
    BOOKSCAN_DATA=/data \
    BOOKSCAN_NO_BROWSER=1 \
    HOME=/data \
    HF_HOME=/data/models \
    OMP_NUM_THREADS=4

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-venv ca-certificates \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-ita tesseract-ocr-osd \
        libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv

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
