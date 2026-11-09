### Fixed

- The secret scan no longer stops on a deeply nested JSON file inside `config/`, `environments/` or `integration/`. The `envSecret` reader those folders go through was still recursive, so a file nested a few thousand levels deep failed the scan and the pre-commit hook refused the commit with no cause the user could act on. It now walks the file iteratively, like the rest of the scan.
