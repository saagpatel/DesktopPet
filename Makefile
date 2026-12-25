.PHONY: dev build test lint clean install check check-tools check-web check-scripts check-rust

install:
	npm ci

dev:
	npm run dev

build:
	npm run build

test:
	npm test

lint:
	npm run lint

clean:
	rm -rf node_modules dist .next .turbo

# Everything. GitHub runs the three parts side by side, so a new check belongs in one of them.
check: check-tools check-web check-scripts check-rust

check-tools:
	@missing=0; for tool in node npm cargo; do \
		if ! command -v $$tool >/dev/null 2>&1; then echo "Missing $$tool; install Node.js 26 and the pinned Rust toolchain first."; missing=1; fi; \
	done; test $$missing -eq 0 || exit 1

check-web:
	npm run lint
	npm run typecheck
	npm test
	npm run test:pack-qa
	npm run build
	npm run check:performance-budget
	npm run perf:bundle:gate
	npm run perf:assets

# The repository's shell scripts run on the Mac's own bash and tools, so GitHub tests them on a Mac.
check-scripts:
	npm run test:scripts

check-rust:
	cd src-tauri && cargo fmt --all -- --check
	cd src-tauri && cargo clippy --locked --all-targets -- -D warnings
	cd src-tauri && cargo test --locked
