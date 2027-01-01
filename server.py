import http.server
import socketserver
import os
import webbrowser

PORT = 9118
HOST = "0.0.0.0"  # 默认对局域网开放
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript",
        ".css": "text/css",
        ".html": "text/html",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def main():
    socketserver.TCPServer.allow_reuse_address = True
    os.chdir(WEB_DIR)
    with socketserver.ThreadingTCPServer((HOST, PORT), Handler) as httpd:
        print("=" * 46)
        print("  F1 大奖赛 赛季模式 已启动!")
        print(f"  本机访问:   http://127.0.0.1:{PORT}")
        print(f"  局域网访问: http://0.0.0.0:{PORT}")
        print("  按 Ctrl+C 停止服务器")
        print("=" * 46)
        try:
            webbrowser.open(f"http://127.0.0.1:{PORT}")
        except Exception:
            pass
        httpd.serve_forever()


if __name__ == "__main__":
    main()
