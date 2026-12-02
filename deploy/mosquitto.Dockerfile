FROM eclipse-mosquitto:2.0.23
COPY --chown=mosquitto:mosquitto --chmod=0700 deploy/mosquitto.conf deploy/mosquitto.acl /mosquitto/config/
USER mosquitto
