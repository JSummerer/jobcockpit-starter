FROM python:3.12-slim-bookworm@sha256:935c3c5b12357a7e10caa9c1e6ca5692344d97cf229832ef584be2cec9fc03df

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN mkdir /data && chown 10001:10001 /data && chmod 700 /data
COPY cockpit.py job_fields.py proposal.example.json ./
COPY static/index.html static/app.js static/planning.js static/finder.js \
     static/locale.js static/locale-page.js static/locale-server.js \
     static/style.css static/dashboard.css static/detail.css static/tools.css \
     static/proposal.example.csv ./static/
USER 10001:10001
ENTRYPOINT ["python", "-B", "/app/cockpit.py"]
