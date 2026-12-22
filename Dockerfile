FROM python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN mkdir /data && chown 10001:10001 /data && chmod 700 /data
COPY cockpit.py job_catalog.py job_fields.py proposal.example.json ./
COPY static/index.html static/english.js static/language.js static/app.js \
     static/workspace.js static/planning.js static/applications.js static/personal.js static/writing.js static/capture.js static/research.js static/collection.js static/finder.js \
     static/style.css static/dashboard.css static/detail.css static/tools.css \
     static/proposal.example.csv ./static/
USER 10001:10001
STOPSIGNAL SIGINT
ENTRYPOINT ["python", "-B", "/app/cockpit.py"]
