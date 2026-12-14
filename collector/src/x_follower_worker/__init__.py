"""x-follower 的采集 worker（twscrape）。"""

import os

# twscrape 自带 PostHog 遥测：作为库使用时只在内存里计数、不上报（上报只在它的 CLI 里），
# 但这个进程拿着用户的 cookie，保险起见在导入 twscrape 之前就关掉。tests/test_privacy.py 守着这一条。
os.environ["TWS_TELEMETRY"] = "0"
os.environ["DO_NOT_TRACK"] = "1"

# 代理是每个采集账号自己的（twscrape 的 Account.proxy，在设置页填）。twscrape 取代理时环境变量 TWS_PROXY
# 优先于账号自己的，留着它就有两个事实来源，所以清掉。
os.environ.pop("TWS_PROXY", None)
