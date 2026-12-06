# Synthetic fixture written for Lockstep after the documentation pattern of fastapi/typer (MIT). No vendor text.
import requests
import typer

app = typer.Typer(help="Feeds")


@app.command(name="refresh")
def refresh_feed(feed_id: str):
    requests.post(f"https://api.feeds.example.test/v1/feeds/{feed_id}/refresh")


@app.command()
def show(feed_id: str):
    requests.get(f"https://api.feeds.example.test/v1/feeds/{feed_id}")
