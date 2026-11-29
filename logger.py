"""
Structured logging configuration using loguru
Provides JSON-formatted logs for production and pretty logs for development
"""

import json
import sys
import traceback

from loguru import logger
from config import get_settings

settings = get_settings()

# Cloud Logging reads the level from a top-level "severity" field
_SEVERITY = {
    "TRACE": "DEBUG", "DEBUG": "DEBUG", "INFO": "INFO", "SUCCESS": "INFO",
    "WARNING": "WARNING", "ERROR": "ERROR", "CRITICAL": "CRITICAL",
}


def _cloud_logging_sink(message) -> None:
    """One JSON object per line in Cloud Logging's structured format (severity,
    message, time, source), so its severity filters and Error Reporting work.
    loguru's own serialize=True nests the level under record.level, which Cloud
    Logging doesn't read, so every entry showed no severity. A traceback is
    appended to the message without local variable values."""
    record = message.record
    text = record["message"]
    exc = record["exception"]
    if exc is not None:
        text += "\n" + "".join(traceback.format_exception(exc.type, exc.value, exc.traceback))
    entry = {
        "severity": _SEVERITY.get(record["level"].name, "DEFAULT"),
        "message": text,
        "time": record["time"].isoformat(),
        "logging.googleapis.com/sourceLocation": {
            "file": record["file"].path, "line": record["line"], "function": record["function"],
        },
        "logger": record["name"],
    }
    sys.stdout.write(json.dumps(entry, default=str) + "\n")
    sys.stdout.flush()


def setup_logging():
    """Configure loguru logger based on environment"""

    # Remove default handler
    logger.remove()

    # Diagnose mode prints local variable values in tracebacks (API keys,
    # phrase text), so it is never enabled in production, whatever the format
    is_production = settings.environment == "production"

    if settings.log_format == "json":
        # Production (Cloud Run): structured JSON for Cloud Logging
        logger.add(
            _cloud_logging_sink,
            level=settings.log_level,
            backtrace=False,
            diagnose=False,  # Don't expose sensitive info in production
        )
    else:
        # Development: Pretty colored logs
        logger.add(
            sys.stdout,
            format="<green>{time:YYYY-MM-DD HH:mm:ss}</green> | <level>{level: <8}</level> | <cyan>{name}</cyan>:<cyan>{function}</cyan> - <level>{message}</level>",
            level=settings.log_level,
            colorize=True,
            backtrace=True,
            diagnose=not is_production,
        )

    # Optional file log. Off by default: hosts like Cloud Run collect stdout, and
    # their filesystem is in memory, so files would use the container's RAM.
    if settings.log_to_file:
        logger.add(
            "logs/asl_api_{time:YYYY-MM-DD}.log",
            rotation="00:00",  # Rotate daily
            retention="30 days",
            compression="zip",
            level=settings.log_level,
            serialize=True,
            diagnose=False,
        )

    logger.info(f"Logging configured for {settings.environment} environment")
    return logger


# Create logger instance
app_logger = setup_logging()
