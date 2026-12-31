# Container builds

- `docker/` has one Dockerfile per image. Build from the root of the repository, for example:
  ```bash
  docker build -t aarnn -f BuildFromGit/docker/Dockerfile.debian-aarnn .
  ```
- `generic/setup_pulse_audio.sh` starts PulseAudio and writes its settings to `./.env`.

For the full stack, use `docker compose` as described in section 10.1 of the main [README](../README.md).

Do not put a password or token on a command line or in a build argument: both can be read later, from the shell history or the image. Give the database password when the container starts, as in section 6 of the main README, or in `.env` for `docker compose`.
