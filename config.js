const localHosts = ["localhost", "127.0.0.1"];
const isLocalFrontend =
    window.location.protocol === "file:"
    || (
        window.location.protocol === "http:"
        && localHosts.includes(window.location.hostname)
        && window.location.port !== "5000"
    );
const localApiHost = window.location.hostname || "localhost";

window.APP_CONFIG = {
    API_BASE_URL: isLocalFrontend ? `http://${localApiHost}:5000` : ""
};
