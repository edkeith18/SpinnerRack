using Microsoft.JSInterop;

namespace SpinnerRack.Services;

public sealed class OneDriveService(
    IJSRuntime js,
    IConfiguration configuration) : IAsyncDisposable
{
    private IJSObjectReference? module;

    public async Task InitializeAsync()
    {
        if (module is not null)
            return;

        var settings = configuration.GetSection("OneDrive");

        var clientId = settings["ClientId"]
            ?? throw new InvalidOperationException("Missing ClientId.");

        var authority = settings["Authority"]
            ?? throw new InvalidOperationException("Missing Authority.");

        var redirectPath = settings["RedirectPath"]
            ?? throw new InvalidOperationException("Missing RedirectPath.");

        var imported = await js.InvokeAsync<IJSObjectReference>(
            "import", "./oneDrive.js");

        try
        {
            await imported.InvokeVoidAsync(
                "initialize", clientId, authority, redirectPath);

            module = imported;
        }
        catch
        {
            await imported.DisposeAsync();
            throw;
        }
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

    public async Task<List<OneDriveItem>> GetContentsAsync(string[] folders)
    {
        await InitializeAsync();
        return await module!.InvokeAsync<List<OneDriveItem>>("getContents", RootFolder, folders);
    }

    public async Task<IJSStreamReference> DownloadAsync(string[] folders, OneDriveItem item)
    {
        await InitializeAsync();
        return await module!.InvokeAsync<IJSStreamReference>(
            "download", RootFolder, folders, item, ComicArchiveService.MaxArchiveBytes);
    }
}
