# Synthetic fixture written for Lockstep after the documentation pattern of pallets/click (BSD-3-Clause). No vendor text.
import click
import requests

API = "https://api.boards.example.test"


@click.group()
def cli():
    pass


@cli.group()
def board():
    """Work with boards."""


@board.command("list")
@click.option("--limit", type=int, default=20)
def list_boards(limit):
    requests.get(API + "/v1/boards")


@board.command()
@click.argument("board_id")
@click.option("--force", is_flag=True, required=True)
def archive_board(board_id, force):
    requests.post(f"{API}/v1/boards/{board_id}/archive")


@cli.command()
def version():
    click.echo("1.0")
