"""Optional host capabilities, resolved once for each plugin load."""

try:
    from astrbot.api.agents import TextPart
except ImportError:
    try:
        from astrbot.core.agent.message import TextPart
    except ImportError:
        TextPart = None

try:
    from astrbot.api.agents import Message, MessageCompleted, PlainOutput
except ImportError:
    Message = MessageCompleted = PlainOutput = None

try:
    from astrbot.api.event import MessageChain
    from astrbot.core.agent_output_content import content_from_chain
except ImportError:
    MessageChain = content_from_chain = None

try:
    from astrbot.api.event import ResultContentType
except ImportError:
    try:
        from astrbot.core.message.message_event_result import ResultContentType
    except ImportError:
        ResultContentType = None

try:
    from astrbot.api.util import get_astrbot_data_path, get_astrbot_plugin_data_path
except ImportError:
    try:
        from astrbot.core.utils.astrbot_path import (
            get_astrbot_data_path,
            get_astrbot_plugin_data_path,
        )
    except ImportError:
        get_astrbot_data_path = None
        get_astrbot_plugin_data_path = None

try:
    import aiohttp
except ImportError:
    aiohttp = None

try:
    from astrbot.api.web import error_response, json_response
    from astrbot.api.web import request as web_request

    HAS_WEB_API = True
except ImportError:
    HAS_WEB_API = False
    error_response = json_response = web_request = None
