# SpinnerRack by IvyTronics

A standalone .NET 10 Blazor WebAssembly reader for JPEG comics in ZIP (.cbz) and RAR (.cbr) archives. SharpCompress runs in the browser. No account, API or upload is involved.

## Run locally

Install the .NET 10 SDK and run these commands from the project root.

```powershell
dotnet restore
dotnet run
```

Open the localhost URL printed by the development server. Choose **Open comic** or drop a file on that button. Select one file at a time.

- Click or tap the left or right third, swipe horizontally, or press Left or Right to turn pages. Home and End select the first and last pages.
- Click or tap the center cell of the 3 × 3 grid, or press Tab, to see the filename and page count. Choose **Keep reading** to resume or **Close book** to return to the file picker.
- Press W for fit to width, P for fit to page and F for fullscreen. Press Escape to leave browser fullscreen.

The browser stores the page number under a key containing the filename, byte length and modification time. Fit mode is shared across books. Reopen the same file to resume. Progress is local to this browser and site and can disappear if storage is cleared or blocked.

## Archive support

The reader scans entries sequentially, including solid archives, then sorts JPEG paths in natural numeric order. It keeps the compressed JPEG files as temporary Blob URLs until close. The browser decodes the selected page. Loading takes longer for larger books and may briefly affect responsiveness.

Use single-volume, unencrypted archives. Limits are 128 MiB per archive, 32 MiB per entry, 256 MiB of extracted data and 4,096 entries. These limits cannot guarantee sufficient memory on every device. Use trusted files. Local sample archives belong outside wwwroot and are ignored by Git.

## GitHub Pages

[Open SpinnerRack](https://edkeith18.github.io/SpinnerRack/)

Each push to main runs the Deploy SpinnerRack workflow. It publishes the .NET 10 Release build and deploys only the generated wwwroot directory through GitHub Pages. The Pages source is GitHub Actions. You can also rerun the workflow manually in Actions.

For local checks run `dotnet publish -c Release` and serve `bin/Release/net10.0/publish/wwwroot` with a static HTTP server supporting WebAssembly. The relative base URL supports both / and /SpinnerRack/.
