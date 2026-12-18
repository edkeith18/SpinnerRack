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

export async function getRootContents(rootFolder) {
    const account = msal.getActiveAccount();

    if (!account)
        throw new Error("Not signed in.");

    const result = await msal.acquireTokenSilent({
        scopes: ["Files.Read"],
        account: account
    });

    const folder = encodeURIComponent(rootFolder);

    let url =
        `https://graph.microsoft.com/v1.0/me/drive/root:/${folder}:/children` +
        `?$select=id,name,folder,file,size,remoteItem`;

    const items = [];

    while (url) {
        const response = await fetch(url, {
            headers: {
                Authorization: "Bearer " + result.accessToken
            }
        });

        if (!response.ok)
            throw new Error(`OneDrive error: ${response.status}`);

        const data = await response.json();

        for (const item of data.value) {
            if (item.remoteItem)
                continue;

            if (item.folder || /\.(cbz|cbr)$/i.test(item.name)) {
                items.push({
                    id: item.id,
                    name: item.name,
                    isFolder: !!item.folder,
                    size: item.size
                });
            }
        }

        url = data["@odata.nextLink"] ?? null;
    }

    return items;
}