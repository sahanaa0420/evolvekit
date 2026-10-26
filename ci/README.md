# CI workflow (pending install)

`github-actions-ci.yml` is the GitHub Actions workflow for this repo: Node 20 and 22, then `pnpm install --frozen-lockfile`, build, lint, typecheck and test.

It lives here rather than in `.github/workflows/` because the automation token that pushed this repo lacks GitHub's `workflow` scope. To enable it, run:

```sh
mkdir -p .github/workflows && git mv ci/github-actions-ci.yml .github/workflows/ci.yml
git commit -m "ci: enable GitHub Actions" && git push
```

Push it with your own credentials, or add the file via the GitHub web UI.
