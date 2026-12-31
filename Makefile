all: install build test lint

# Install dependencies
install:
	# Frontend
	npm ci
	# Backend
	go install -v ./pkg/
	go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest

deps-go:
	go install -v ./pkg/

build: build-frontend build-backend
build-frontend:
	npm run build

build-backend:
	mage -v build:backend
build-debug:
	mage -v build:debug

run-frontend:
	npm ci
	npm run dev

run-backend:
	# Rebuilds plugin on changes and kill running instance which forces grafana to restart plugin
	# See .bra.toml for bra configuration details
	bra run

# Build plugin for all platforms (ready for distribution)
dist: dist-frontend dist-backend
dist-frontend:
	npm run build

dist-backend: dist-backend-mage dist-backend-freebsd dist-arm-freebsd-arm64
dist-backend-mage:
	mage -v buildAll
dist-backend-windows: extension = .exe
dist-backend-%:
	$(eval filename = datasource/gpx_zabbix-datasource_$*_amd64$(extension))
	env CGO_ENABLED=0 GOOS=$* GOARCH=amd64 go build -ldflags="-s -w" -o ./dist/$(filename) ./pkg

# ARM
dist-arm: dist-arm-linux-arm-v6 dist-arm-linux-arm64 dist-arm-darwin-arm64 dist-arm-freebsd-arm64
dist-arm-linux-arm-v6:
	env CGO_ENABLED=0 GOOS=linux GOARCH=arm GOARM=6 go build -ldflags="-s -w" -o ./dist/datasource/gpx_zabbix-datasource_linux_arm ./pkg
dist-arm-linux-arm-v7:
	env CGO_ENABLED=0 GOOS=linux GOARCH=arm GOARM=7 go build -ldflags="-s -w" -o ./dist/datasource/gpx_zabbix-datasource_linux_arm ./pkg
dist-arm-%-arm64:
	$(eval filename = datasource/gpx_zabbix-datasource_$*_arm64$(extension))
	env CGO_ENABLED=0 GOOS=$* GOARCH=arm64 go build -ldflags="-s -w" -o ./dist/$(filename) ./pkg

.PHONY: test
test: test-frontend test-backend
test-frontend:
	npm test
test-backend:
	go test ./pkg/...
test-ci:
	npm run test:ci
	mkdir -p tmp/coverage/golang/
	go test -race -coverprofile=tmp/coverage/golang/coverage.txt -covermode=atomic ./pkg/...

.PHONY: clean
clean:
	-rm -r ./dist/

.PHONY: lint
lint:
	npm run lint
	golangci-lint run ./pkg/...

sign-package:
	npm run sign

package: install dist sign-package

zip:
	cp -r dist/ alexanderzobnin-zabbix-app
	zip -r alexanderzobnin-zabbix-app.zip alexanderzobnin-zabbix-app
	rm -rf alexanderzobnin-zabbix-app
