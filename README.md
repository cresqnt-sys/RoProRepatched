<div align="center">

# RoProRepatched

This patches the [RoPro extension](https://chromewebstore.google.com/detail/ropro-enhance-your-roblox/adbacgifemdbhdkfppmeilbgppmhaobf) allowing you to get RoPro Rex ($7.99/month) for free. Some features won't work though, refer to [features that won't work](#features-that-wont-work).

</div>

---

> [!CAUTION]
> **Be careful with software like this!** Patchers and "free paid extension" tools are very commonly viruses, malware, or account/cookie stealers. You should never blindly trust random executables you find online.
>
> **Official source:** The only official source for RoProRepatched is this repository (https://github.com/cresqnt-sys/RoProRepatched). Any repacks, mirrors, or reuploads from other sites or third parties are unofficial, outside my control, and may be tampered with or contain malware.
>
> This project is completely open source so you don't have to take anyone's word for it. You can read through all the code yourself in [`src/`](src/) to verify it's safe, check how the releases are built in [`.github/workflows/release.yml`](.github/workflows/release.yml), or just run it directly from source instead of using the `.exe`.

## Usage

**Assuming you're not a developer, go to releases and download the latest executable.**

If you are a developer, figure it out yourself... I'm sure you're smart enough :3

## Screenshot(s)

<img src="https://i.postimg.cc/xCqQnNtj/image.png" />

## Options (For Developers)

```sh
node src/cli.js --detect     # list detected browsers and RoPro folders
node src/cli.js --yes        # patch the top detected folder without asking
node src/cli.js --help
node src/cli.js --version
```

## Features that won't work

Basically some features are enforced by a server and can't just be patched on your PC, below is a list (courtesy of an orange spiked (spark?) ball):

- Trade Board (`/board`) — viewing offers, posting or deleting trade offers, and managing the Trade Board wishlist
- Trade values, demand, projected warnings, trade previews, calculators, quick item search, and profile value cache
- Extended playtime sorts (past week, month, and all-time) on the home and game pages
- Server age, Oldest/Newest server filters, and server connection score (city/region filtering works via local probing, but server uptime tracking is server-side)
- RoPro Plus/Rex profile badge visible to other users

### A few features only work locally:

- **Profile themes:** animated themes and HSL color adjustments apply on your screen (and as global themes), but saving paid themes to RoPro's servers or showing them to other users is rejected by the server.
- **Sandbox outfits:** creating, loading, updating, and deleting outfits work in local browser storage, but do not sync to RoPro's cloud.
- **Trade bot flags:** flagging and unflagging traders works locally in browser storage, but RoPro's shared community bot database is not fetched.
- **Server Region Picker:** runs in place without unpacking by probing Roblox servers and resolving regions via `get.geojs.io` / `ipwho.is`, this is not stock functionality and this was added in by me to circumvent needing the RoPro server to resolve regions.

## Contributing

Contributions are welcome! I'm too lazy to write guidelines or whatever, but just open a PR and if I have time I'll review it.

## Disclaimer

This project is provided strictly for educational and research purposes only. Use it at your own risk. Modifying third-party extensions may violate their terms of service, and the author is not responsible for any issues, bans, or damages resulting from using this tool.

## License

MIT NON-AI License. See [LICENSE](LICENSE).

---

<sub>This project is not affiliated with or endorsed by RoPro or RoPro Software Corporation.</sub>
