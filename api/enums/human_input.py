from enum import StrEnum


class HumanInputSurface(StrEnum):
    """The access entry receiving a form response, independent of the run's origin."""

    SERVICE_API = "service_api"
    CONSOLE = "console"
    BACKSTAGE = "backstage"
    OPENAPI = "openapi"
    WEB_APP = "web_app"
