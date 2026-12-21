using Microsoft.JSInterop;

namespace SpinnerRack.Services;

public enum CollectionSource { OneDrive, Friends }

public sealed class OneDriveService(
    IJSRuntime js,
    IConfiguration configuration) : IAsyncDisposable
{
    private IJSObjectReference? module;

    private bool initialized;

    private async Task<IJSObjectReference> ImportAsync() =>
        module ??= await js.InvokeAsync<IJSObjectReference>("import", "./oneDrive.js");

    public async Task EnterFriendsAsync()
    {
        var settings = configuration.GetSection("Friends");
        await (await ImportAsync()).InvokeVoidAsync("enterFriends",
            settings["ClientId"], settings["Authority"], configuration["OneDrive:RedirectPath"],
            settings["Scope"], settings["ApiBase"]);
    }

    public ValueTask LeaveFriendsAsync() => module!.InvokeVoidAsync("leaveFriends");

    public static string FriendlyError(JSException error) => error.Message.Split('\n')[0].Trim() switch
    {
        "Friends 400" => "Invalid request. Reopen the collection and try again.",
        "Friends 401" => "Session expired. Sign out and reopen Ed’s Collection to sign in.",
        "Friends 403" => "Access denied. Sign out and use the invited email address.",
        "Friends 404" => "This folder or comic is unavailable. Go back and reopen the folder.",
        "Friends 502" => "The collection couldn’t be retrieved. Please try again later.",
        _ => "Couldn’t reach the collection or verify the file. Check your connection and try again."
    };

    public async Task InitializeAsync()
    {
        if (initialized)
            return;

        var settings = configuration.GetSection("OneDrive");

        var clientId = settings["ClientId"]
            ?? throw new InvalidOperationException("Missing ClientId.");

        var authority = settings["Authority"]
            ?? throw new InvalidOperationException("Missing Authority.");

        var redirectPath = settings["RedirectPath"]
            ?? throw new InvalidOperationException("Missing RedirectPath.");

        await (await ImportAsync()).InvokeVoidAsync("initialize", clientId, authority, redirectPath);
        initialized = true;
    }

    public async Task<string?> SignInAsync()
    {
        await InitializeAsync();
        return await module!.InvokeAsync<string?>("signIn");
    }

    public async Task<string?> GetUsernameAsync()
    {
        await InitializeAsync();
        return await module!.InvokeAsync<string?>("getUsername");
    }

    public async ValueTask DisposeAsync()
    {
        if (module is not null)
            await module.DisposeAsync();
    }

    private string RootFolder => configuration["OneDrive:RootFolder"]
        ?? throw new InvalidOperationException("Missing RootFolder.");

    public string RootName => RootFolder.Trim('/').Split('/').Last() is { Length: > 0 } name
        ? name : "OneDrive";

    public async Task<List<OneDriveItem>> GetContentsAsync(CollectionSource source, string[] folders)
    {
        if (source == CollectionSource.Friends)
            return await module!.InvokeAsync<List<OneDriveItem>>("friendCatalog", (object)folders);
        await InitializeAsync();
        return await module!.InvokeAsync<List<OneDriveItem>>("getContents", RootFolder, folders);
    }

    public async Task<IJSStreamReference> DownloadAsync(CollectionSource source, string[] folders, OneDriveItem item)
    {
        if (source == CollectionSource.Friends)
            return await module!.InvokeAsync<IJSStreamReference>(
                "friendDownload", folders, item, ComicArchiveService.MaxArchiveBytes);
        await InitializeAsync();
        return await module!.InvokeAsync<IJSStreamReference>(
            "download", RootFolder, folders, item, ComicArchiveService.MaxArchiveBytes);
    }
}
