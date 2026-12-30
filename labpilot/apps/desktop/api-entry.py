"""Use an OS-assigned port without releasing the socket before Uvicorn binds."""
import socket

import uvicorn


if __name__ == "__main__":
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        print("LABPILOT_API_PORT=" + str(listener.getsockname()[1]), flush=True)
        server = uvicorn.Server(
            uvicorn.Config("app.main:app", proxy_headers=False, log_level="warning")
        )
        server.run(sockets=[listener])
