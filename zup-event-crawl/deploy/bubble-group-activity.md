# 群聊统计的只读连接

审核台服务和命令行共用 `lib/bubble-group-activity.js`。部署时按锁文件安装含 `mysql2` 的依赖，服务端分别注入 `ZUP_IM_STATS_PROD_URL` 和 `ZUP_IM_STATS_TEST_URL`。格式为 MySQL 连接 URI，用户名和密码须做 URL 编码。只为使用自研群的环境配置，各环境独立，不回退到其他环境。凭据仅放在受保护的服务端配置中。

同机正式部署也支持在 zup-review 的 systemd 服务中单独启用 `ZUP_IM_STATS_LOCAL_READONLY=1`（Node 22）。仅当正式统计 URL 未设置时，子进程从同机 IM 配置读取连接信息，按固定的群号和时间参数执行查询。它使用原 IM 业务账号，MySQL 会话和事务强制只读，检查通过才查询。这种方式没有账号级权限隔离。不得把业务库密码填入审核台环境变量。测试环境不能启用同机连接。日后配置独立账号时移除该开关。

给独立统计账号仅授予下列列的 SELECT 权限。无需消息正文、腾讯回调、用户资料或写权限。

| 表 | 列 |
| --- | --- |
| im_groups | group_id, conversation_id, owner_id, name, member_count, status |
| im_group_members | group_id, user_id, status, joined_at |
| im_chat_messages | conversation_id, sender_id, message_type, status, server_time |

按北京时间自然日选择区间，数据库连接使用 UTC。范围限定为当前未过期气泡关联的活跃群，按群号去重。进群仅计算仍在群的非群主成员，发言按群和发送人统计区间内的可见用户消息，排除群主。已过期气泡、已退群者的进群历史均不在该口径中。测试环境保留旧腾讯群查询。

用 `node --test test/bubble-group-activity.test.js` 检查路由和时间范围。部署后在正式环境选近 7 天，核对读取群数、未统计群数和参与明细。未配置、读库失败或全部群缺失应显示错误。
