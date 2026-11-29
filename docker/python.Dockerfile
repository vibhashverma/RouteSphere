# FastAPI services. Build with: --build-arg SERVICE=tracking-service | route-service  (context: repo root)
FROM python:3.12-slim
ARG SERVICE
ARG PORT=8001
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=$PORT
WORKDIR /srv
RUN apt-get update && apt-get install -y --no-install-recommends tini curl && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home app
COPY apps/${SERVICE}/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY apps/${SERVICE}/app ./app
USER app
EXPOSE $PORT
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 CMD curl -fsS http://127.0.0.1:${PORT}/health || exit 1
ENTRYPOINT ["tini", "--"]
# uvicorn handles SIGTERM: in-flight requests finish, lifespan shutdown closes the DB pool
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --timeout-graceful-shutdown 10"]
