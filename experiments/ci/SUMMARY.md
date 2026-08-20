# CI proof

Scratch execution of the leftover `ci/lockstep.yml` audit job.
Harbor is a reference environment, not a customer.
Docker/`act` was not used. The audit step ran against a local Harbor HTTP server.

| Run | Findings | Exit |
| --- | ---: | ---: |
| injected Python 0.1.0 lie | 4 | 1 |
| fixed Python 0.1.1 | 0 | 0 |

See `lie.txt` and `pass.txt`. Tokens are not written.
