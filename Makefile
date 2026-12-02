# 纸上打飞机 · 飞牛 fnOS 应用
#
#   make test    跑全部单测
#   make build   交叉编译 linux/amd64 + arm64 服务端到打包目录
#   make pack    打包 .fpk（x86 与 arm 各一个，自动下载 fnpack）
#   make all     test + pack
#
# 依赖：go、curl、make；打包另需 fnpack（本文件会自动下载 1.2.3）
#
# fnOS 的 manifest 里 platform 只能填单值（x86 / arm / all），
# 所以双架构要出两个包：x86_64 二进制进 x86 包，aarch64 进 arm 包。

APP        := planeduel
PKGDIR     := dist/pkg/$(APP)
MANIFEST   := $(PKGDIR)/manifest
VERSION    := $(shell sed -n 's/^version[[:space:]]*=[[:space:]]*//p' $(MANIFEST) | tr -d ' ')
BINDIR     := $(PKGDIR)/app/$(APP)
BINPREFIX  := $(BINDIR)/$(APP)-server

FNPACK_VER ?= 1.2.3
FNPACK     ?= $(CURDIR)/fnpack
FNPACK_URL ?= https://static2.fnnas.com/fnpack/fnpack-$(FNPACK_VER)-linux-amd64

# goarch:二进制后缀:fnOS platform
ARCHS      := amd64:x86_64:x86 arm64:aarch64:arm
GOFLAGS    := -trimpath
LDFLAGS    := -s -w

.PHONY: help build build-amd64 build-arm64 test vet fmt ui-test run pack fnpack docker clean all

help: ## 显示可用命令
	@awk 'BEGIN{FS=":.*## "} /^[a-zA-Z_-]+:.*## /{printf "  \033[36m%-8s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

build: ## 交叉编译 x86_64 + aarch64 两个架构到打包目录
	@mkdir -p $(BINDIR)
	@for pair in $(ARCHS); do \
		arch=$${pair%%:*}; rest=$${pair#*:}; suffix=$${rest%%:*}; \
		echo ">> $(APP) v$(VERSION)  linux/$$arch -> planeduel-server-$$suffix"; \
		CGO_ENABLED=0 GOOS=linux GOARCH=$$arch \
			go build $(GOFLAGS) -ldflags "$(LDFLAGS)" -o $(BINDIR)/planeduel-server-$$suffix ./cmd/server || exit 1; \
		chmod +x $(BINDIR)/planeduel-server-$$suffix; \
	done
	@ls -lh $(BINDIR)/planeduel-server-*

build-amd64: ## 只构建 x86_64
	@mkdir -p $(BINDIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build $(GOFLAGS) -ldflags "$(LDFLAGS)" -o $(BINDIR)/planeduel-server-x86_64 ./cmd/server
	@chmod +x $(BINDIR)/planeduel-server-x86_64 && ls -lh $(BINDIR)/planeduel-server-x86_64

build-arm64: ## 只构建 aarch64
	@mkdir -p $(BINDIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build $(GOFLAGS) -ldflags "$(LDFLAGS)" -o $(BINDIR)/planeduel-server-aarch64 ./cmd/server
	@chmod +x $(BINDIR)/planeduel-server-aarch64 && ls -lh $(BINDIR)/planeduel-server-aarch64

test: ## 跑全部单测（规则引擎 / 房间 / 重连 / 观战 / 昵称）
	go test ./... -count=1

vet: ## 静态检查
	go vet ./...

fmt: ## 代码格式化
	gofmt -l -w ./cmd ./internal

run: ## 本地运行（管理口 http://127.0.0.1:18088）
	go run ./cmd/server -data ./data

fnpack: ## 下载 fnpack 打包工具
	@if [ -x "$(FNPACK)" ]; then \
		echo ">> fnpack 已就绪: $(FNPACK)"; \
	else \
		echo ">> 下载 fnpack $(FNPACK_VER)"; \
		curl -fSL --retry 3 -o "$(FNPACK)" "$(FNPACK_URL)"; \
		chmod +x "$(FNPACK)"; \
	fi

pack: build fnpack ## 打包成两个 fnOS 安装包（x86 / arm 各一个）
	@set -e; \
	mkdir -p dist/build; \
	for pair in $(ARCHS); do \
		_goarch=$${pair%%:*}; _rest=$${pair#*:}; _suffix=$${_rest%%:*}; _plat=$${_rest##*:}; \
		_stage=dist/build/$(APP)-$$_plat; \
		echo ">> 打包 $$_plat（linux/$$_goarch，二进制 planeduel-server-$$_suffix）"; \
		rm -rf "$$_stage"; \
		cp -R $(PKGDIR) "$$_stage"; \
		rm -f "$$_stage"/*.fpk "$$_stage"/app/$(APP)/$(APP)-server-*; \
		cp $(BINDIR)/$(APP)-server-$$_suffix "$$_stage"/app/$(APP)/; \
		sed -i "s/^platform[[:space:]]*=.*/platform              = $$_plat/" "$$_stage"/manifest; \
		chmod +x "$$_stage"/cmd/* "$$_stage"/app/$(APP)/$(APP)-server-$$_suffix; \
		( cd "$$_stage" && "$(FNPACK)" build ); \
		_out=dist/$(APP)_$${_plat}_v$(VERSION).fpk; \
		mv "$$_stage"/*.fpk "$$_out"; \
		( cd dist && (sha256sum "$$(basename "$$_out")" > "$$(basename "$$_out").sha256" 2>/dev/null || \
			shasum -a 256 "$$(basename "$$_out")" > "$$(basename "$$_out").sha256" 2>/dev/null || true) ); \
	done
	@ls -lh dist/*.fpk dist/*.sha256
	@# 兜底：两个包缺一个就失败，别静默出一个
	@set -e; for _p in x86 arm; do _f="dist/$(APP)_$${_p}_v$(VERSION).fpk"; \
		if [ ! -f "$$_f" ]; then echo "ERROR: 缺少安装包 $$_f" >&2; exit 1; fi; \
	done; echo ">> 两个架构的安装包都齐了"
	@echo ">> x86 包给 AMD / Intel 机型，arm 包给 ARM64 机型"

all: test pack ## 测试 + 打包

ui-test: ## 前端渲染冒烟测试（需要 node）
	@node tools/ui_smoke.js internal/app/web/app.js
	@node tools/placing_domtest.js internal/app/web/app.js
	@node tools/ink_domtest.js internal/app/web/app.js
	@node tools/offline_domtest.js internal/app/web/app.js
	@node tools/chat_domtest.js internal/app/web/app.js
	@node tools/nick_domtest.js internal/app/web/app.js

docker: ## 本地构建容器镜像（需要 docker）
	docker build -t $(APP):$(VERSION) --build-arg VERSION=v$(VERSION) .

clean: ## 清理构建产物
	@rm -rf bin dist/build dist/*.fpk dist/*.sha256 dist/pkg.tar.gz $(BINPREFIX)-* dist/pkg/$(APP)/app/$(APP)/$(APP)-server $(FNPACK)
	@echo ">> 已清理"
