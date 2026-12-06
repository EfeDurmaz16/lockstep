# Synthetic fixture written for Lockstep after the documentation pattern of fastapi/typer (MIT). No vendor text.
import httpx
import typer

app = typer.Typer()
users = typer.Typer()
app.add_typer(users, name="users")


@users.command("list")
def list_users(limit: int = 20):
    httpx.get("https://api.people.example.test/v1/users")


@users.command()
def delete_user(user_id: str, force: bool = typer.Option(False)):
    httpx.delete(f"https://api.people.example.test/v1/users/{user_id}")


@app.command()
def version():
    print("1.0")
