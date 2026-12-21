import { PublicClientApplication } from "@azure/msal-browser";

let msal;

export async function initialize(clientId, authority, redirectPath) {
    msal = new PublicClientApplication({
        auth: {
            clientId: clientId,
            authority: authority,
            redirectUri: new URL(redirectPath, document.baseURI).href
        }
    });

    await msal.initialize();
}

export async function signIn() {
    const result = await msal.loginPopup({
        scopes: ["Files.Read"]
    });

    msal.setActiveAccount(result.account);

    return result.account.username;
}

export function getUsername() {
    return msal.getActiveAccount()?.username ?? null;
}

const graph = "https://graph.microsoft.com/v1.0/me/drive/";
const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function drivePath(root, folders) {
    const parts = [...root.split("/").filter(Boolean), ...folders];
    if (!root.trim() || parts.some(p => !p || p === "." || p === ".." || /[\\/]/.test(p)))
        throw new Error("Invalid OneDrive path.");
    return parts.length ? graph + "root:/" + parts.map(encodeURIComponent).join("/") : graph + "root";
}

async function authorize() {
    const account = msal.getActiveAccount();
    if (!account) throw new Error("Sign in required.");
    const result = await msal.acquireTokenSilent({ scopes: ["Files.Read"], account });
    return { Authorization: "Bearer " + result.accessToken };
}

async function metadata(url, headers) {
    if (new URL(url).origin !== "https://graph.microsoft.com")
        throw new Error("Invalid Graph page.");
    const response = await fetch(url, { headers, redirect: "error" });
    if (!response.ok) throw new Error("OneDrive request failed: " + response.status);
    return response.json();
}

export async function getContents(root, folders) {
    const headers = await authorize();
    const path = drivePath(root, folders);
    let url = path + (path === graph + "root" ? "" : ":") +
        "/children?$select=id,name,folder,file,size,remoteItem";
    const items = [];
    while (url) {
        const data = await metadata(url, headers);
        for (const item of data.value) {
            if (item.remoteItem || !(item.folder || (item.file && /\.cb[rz]$/i.test(item.name)))) continue;
            items.push({ id: item.id, name: item.name, isFolder: !!item.folder, size: item.size });
        }
        url = data["@odata.nextLink"];
    }
    return items.sort((a, b) => b.isFolder - a.isFolder || compare.compare(a.name, b.name));
}

export async function download(root, folders, item, limit) {
    // Revalidate the selected path before using its short-lived download URL.
    const path = drivePath(root, [...folders, item.name]);
    const file = await metadata(path, await authorize());
    const url = file["@microsoft.graph.downloadUrl"];

    if (file.id !== item.id)
        throw new Error("File ID mismatch.");

    if (file.remoteItem)
        throw new Error("Remote item detected.");

    if (!file.file)
        throw new Error("Missing file metadata.");

    return streamFile(url, file, limit);
}

async function streamFile(url, file, limit, redirect = "follow") {
    if (file.size > limit)
        throw new Error("File exceeds size limit.");

    if (!url)
        throw new Error("Missing download URL.");

    if (new URL(url).protocol !== "https:")
        throw new Error("Invalid download URL protocol.");

    const clock = document.querySelector(".downloading .timepiece");
    const counter = document.querySelector(".downloading .bytes");
    const mb = n => (n / 1e6).toFixed(file.size < 100000 ? 3 : 1);
    let lastPaint = 0;
    function report(bytes) {
        if (!clock || !counter || !file.size) return;
        lastPaint = performance.now();
        counter.textContent = mb(bytes) + " of " + mb(file.size) + " MB";
        clock.setAttribute("aria-valuenow", Math.floor(100 * bytes / file.size));
        window.rack.clockProgress(clock.querySelector("svg"), 100 * bytes / file.size, 100);
    }
    report(0);

    // Graph preauthorizes this URL. Never forward the Graph token to the file host.
    const response = await fetch(url, { credentials: "omit", cache: "no-store", redirect });
    if (!response.ok || !response.body) throw new Error("Download failed.");
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit || bytes > file.size) {
            await reader.cancel();
            throw new Error("Unexpected download size.");
        }
        chunks.push(value);
        if (performance.now() - lastPaint >= 80) report(bytes);
    }
    if (bytes !== file.size) throw new Error("Incomplete download.");
    report(bytes);
    return new Blob(chunks);
}

let friends, scopes, api;

export async function enterFriends(clientId, authority, redirectPath, scope, base) {
    if (!friends) {
        const client = new PublicClientApplication({
            auth: { clientId, authority, redirectUri: new URL(redirectPath, document.baseURI).href },
            cache: { cacheLocation: "sessionStorage" }
        });
        await client.initialize();
        friends = client;
        scopes = [scope];
        api = base;
    }
    if (!friends.getActiveAccount()) {
        const result = await friends.loginPopup({ scopes, prompt: "select_account" });
        friends.setActiveAccount(result.account);
    }
}

export async function leaveFriends() {
    const account = friends.getActiveAccount();
    friends.setActiveAccount(null);
    if (account) await friends.clearCache({ account });
}

async function requestFriends(endpoint, folders, comicId) {
    const url = new URL("friends/" + endpoint, api);
    for (const id of folders) url.searchParams.append("folderId", id);
    if (comicId !== undefined) url.searchParams.set("comicId", comicId);

    const account = friends.getActiveAccount();
    if (!account) throw new Error("Friends 401");
    let token;
    try {
        token = await friends.acquireTokenSilent({ scopes, account });
    } catch {
        if (friends.getActiveAccount()?.homeAccountId === account.homeAccountId) await leaveFriends();
        throw new Error("Friends 401");
    }
    const response = await fetch(url, {
        headers: { Authorization: "Bearer " + token.accessToken },
        redirect: "error", credentials: "omit", cache: "no-store"
    });
    if (!response.ok) {
        if (response.status === 401 && friends.getActiveAccount()?.homeAccountId === account.homeAccountId)
            await leaveFriends();
        throw new Error("Friends " + response.status);
    }
    return response.json();
}

export function friendCatalog(folders) {
    return requestFriends("catalog", folders);
}

export async function friendDownload(folders, item, limit) {
    const file = await requestFriends("download", folders, item.id);
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size !== item.size)
        throw new Error("Unexpected download size.");
    return streamFile(file.downloadUrl, file, limit, "error");
}
