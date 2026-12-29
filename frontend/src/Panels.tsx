import { Avatar, AvatarControls } from "./Profile";
import { useState, type FormEvent } from "react";
import { LogOut, Check } from "lucide-react";
import type { Data, Save } from "./model";
type Props = {
  data: Data;
  save: Save;
};
export function fields(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<
    string,
    string
  >;
}
function Credentials({
  name = "",
  pin = false,
  create = false,
}: {
  name?: string;
  pin?: boolean;
  create?: boolean;
}) {
  return (
    <>
      {name ? (
        <input type="hidden" value={name} name="name" />
      ) : (
        <label>
          用户名
          <input
            name="name"
            defaultValue={name}
            required
            autoComplete="username"
          />
        </label>
      )}
      <label>
        {pin ? "4 位 PIN" : "管理员密码"}
        <input
          name="password"
          type="password"
          required
          minLength={pin ? 4 : 8}
          maxLength={pin ? 4 : 128}
          placeholder={pin ? "4 位数字" : "至少 8 位"}
          inputMode={pin ? "numeric" : "text"}
          autoComplete={create ? "new-password" : "current-password"}
        />
      </label>
    </>
  );
}
export function Account({ data, save }: Props) {
  const { users, user } = data;
  const [account, switchTo] = useState("");
  return (
    <>
      {" "}
      {users.map((x) => (
        <div className="member" key={x.id}>
          <button
            aria-expanded={account === x.name}
            onClick={() => switchTo(account === x.name ? "" : x.name)}
          >
            <Avatar user={x} />
            {x.name} · {x.admin ? "管理员" : x.age + " 岁"}
            {user.name === x.name && <Check />}
          </button>
          {account === x.name && (
            <form key={account} onSubmit={(e) => save("login", fields(e))}>
              <Credentials name={account} pin={!x.admin} />
              <button className="gold">切换用户</button>
            </form>
          )}
          {user.admin && !x.admin && account === x.name && (
            <section>
              <h3>管理 {x.name}</h3>
              <AvatarControls user={x} save={save} />
              <form
                onSubmit={(e) => {
                  const v = fields(e);
                  save("member", {
                    id: x.id,
                    age: +v.age,
                    password: v.password,
                  });
                }}
              >
                <label>
                  最高年龄分级
                  <input
                    type="number"
                    required
                    name="age"
                    min="0"
                    max="18"
                    defaultValue={x.age}
                  />
                </label>
                <label>
                  重置 PIN
                  <input
                    type="password"
                    pattern="[0-9]{4}"
                    placeholder="留空保持原 PIN"
                    name="password"
                  />
                </label>
                <button className="gold">保存成员</button>
              </form>
              <details>
                <summary>删除成员</summary>
                <p>该成员的进度和列表将一并删除。</p>
                <button onClick={() => save("deleteMember", { id: x.id })}>
                  确认删除
                </button>
              </details>
            </section>
          )}
        </div>
      ))}
      {user.admin && (
        <details>
          <summary>修改管理员密码</summary>
          <form onSubmit={(e) => save("password", fields(e))}>
            <label>
              当前密码
              <input
                required
                name="current"
                type="password"
                autoComplete="current-password"
              />
            </label>
            <label>
              新密码
              <input
                required
                name="password"
                type="password"
                minLength={8}
                autoComplete="new-password"
              />
            </label>
            <button className="gold">更新密码</button>
          </form>
        </details>
      )}
      {user.admin && (
        <details>
          <summary>添加家庭成员</summary>
          <form
            onSubmit={(e) => {
              const v = fields(e);
              save("user", { ...v, age: +v.age });
            }}
          >
            <Credentials pin create />
            <label>
              允许观看的最高分级
              <input
                required
                type="number"
                name="age"
                min="0"
                max="18"
                defaultValue="12"
              />
            </label>
            <button className="gold">创建成员</button>
          </form>
        </details>
      )}
      <button onClick={() => save("logout")}>
        <LogOut />
        退出登录
      </button>
    </>
  );
}
