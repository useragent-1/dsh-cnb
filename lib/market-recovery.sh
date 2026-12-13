# 在当前开发环境内恢复部署。只处理已知故障，不执行日志内容，不输出配置或凭据。
market_run() {
  _name=$1
  _optional=$2
  shift 2
  _pulls=0
  _mapped=0
  while :; do
    if _out=$("$@" 2>&1); then
      # docker run -d 正常只返回容器 ID，避免回显镜像拉取或凭据相关信息。
      return 0
    fi
    case "$_out" in
      *unauthorized*|*Unauthorized*|*denied*|*"401 "*|*"403 "*) _why=access;;
      *"manifest unknown"*|*"no matching manifest"*) _why=image;;
      *"port is already allocated"*|*"address already in use"*)
        _why=port
        # 只调整尚未启动的单网页容器。不停止占用者，不改容器监听端口。
        if [ "$_web" -gt 0 ] && [ "$_mapped" = 0 ]; then
          _state=$(docker inspect -f '{{.State.Status}}' "$_name" 2>/dev/null || echo missing)
          case "$_state" in
            created) docker rm "$_name" >/dev/null 2>&1 || break;;
            missing) ;;
            *) break;;
          esac
          _mapped=18080
          if [ "$_web" = 18080 ]; then _mapped=18081; fi
          _prev=""
          for _arg do
            shift
            if [ "$_prev" = -p ] && [ "$_arg" = "0.0.0.0:$_web:$_web/tcp" ]; then
              _arg="0.0.0.0:$_mapped:$_web/tcp"
            elif [ "$_prev" = -e ] && [ -n "$DOMAIN_FOR_APP" ] && [ "${_arg#*=}" = "$DOMAIN_FOR_APP" ]; then
              _arg="${_arg%%=*}=$(printf '%s' "$DOMAIN_FOR_APP" | sed "s/-$_web[.]cnb[.]run/-$_mapped.cnb.run/")"
            fi
            set -- "$@" "$_arg"
            _prev=$_arg
          done
          echo "MARKET_REPAIR=port:$_name"
          continue
        fi;;
      *"no space left"*|*"out of memory"*) _why=resource;;
      *'exec: "-'*'executable file not found'*)
        # 插件追加的可选参数替换了镜像 CMD。仅当容器从未启动且有默认命令才回退。
        _why=command
        if [ "$_optional" -gt 0 ] && [ "$(docker inspect -f '{{.State.Status}}' "$_name" 2>/dev/null)" = created ]; then
          _cmd=$(docker inspect -f '{{.Image}}' "$_name" 2>/dev/null) || break
          _default=$(docker image inspect -f '{{json .Config.Cmd}}' "$_cmd" 2>/dev/null) || break
          case "$_default" in ''|null|'[]') break;; esac
          docker rm "$_name" >/dev/null 2>&1 || break
          # 保留原始 argv 边界，只去掉插件追加的尾部参数。
          _keep=$(($# - _optional))
          while [ "$_keep" -gt 0 ]; do
            set -- "$@" "$1"
            shift
            _keep=$((_keep - 1))
          done
          shift "$_optional"
          _optional=0
          echo "MARKET_REPAIR=default-command:$_name"
          continue
        fi;;
      *"timeout"*|*"timed out"*|*"connection reset"*|*"temporary failure"*|*"unexpected EOF"*|*"TLS handshake"*|*"502 "*|*"503 "*|*"504 "*)
        _why=network
        # 只在 Docker 尚未创建容器时重试同一个镜像，避免重复执行初始化。
        if [ "$_pulls" -lt 2 ] && ! docker inspect "$_name" >/dev/null 2>&1; then
          _pulls=$((_pulls + 1))
          echo "MARKET_REPAIR=retry-pull:$_name$_pull_mode"
          sleep $((_pulls * _pull_delay))
          continue
        fi;;
      *) _why=start;;
    esac
    break
  done
  echo "MARKET_BLOCK=$_why:$_name"
  return 1
}

market_reconnect() {
  # 依赖启动较慢时，应用可能仍在 Docker 的退避重启中。只恢复本次启动的应用。
  _logs=$(docker logs --tail 60 "$1" 2>&1) || return 1
  case "$_logs" in
    *"authentication failed"*|*"invalid password"*|*"permission denied"*|*"Access denied"*) return 1;;
    *ECONNREFUSED*|*"connection refused"*|*"Connection refused"*|*EAI_AGAIN*|*"database system is starting up"*|*"LOADING Redis"*) ;;
    *) return 1;;
  esac
  echo "MARKET_REPAIR=reconnect:$1$_reconnect_mode"
  if [ "$_reconnect_mode" = :slow ]; then sleep 8; fi
  docker restart -t 5 "$1" >/dev/null 2>&1 || return 1
}
