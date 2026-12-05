import html from "./chokutsu_p2p.html";

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/chokutsu_p2p.html") {
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=300",
        },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};
