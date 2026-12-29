use super::*;

const SAVE_SERIES: &str = "REPLACE INTO progress(user,media,pos,watched,updated)
                 SELECT ?,id,0,?,? FROM media
                 WHERE lib=(SELECT lib FROM media WHERE id=?)
                   AND json_extract(json_patch(data,edits),'$.show')=?
                   AND (? OR json_extract(data,'$.season')=?)
                   AND coalesce(json_extract(json_patch(data,edits),'$.age'),?)<=?";
fn batch(
    c: &mut Connection,
    user: i64,
    age: i64,
    default_age: i64,
    v: &V,
    list: Option<i64>,
) -> Result<()> {
    let mut ids: Vec<i64> =
        serde_json::from_value(v["ids"].clone()).map_err(|_| bad("媒体编号格式错误"))?;
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| seen.insert(*id));
    if ids.is_empty() {
        return Err(bad("请选择媒体"));
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let raw = json!(ids).to_string();
    let allowed:i64=tx.query_row("SELECT count(*) FROM media WHERE id IN (SELECT value FROM json_each(?)) AND coalesce(json_extract(json_patch(data,edits),'$.age'),?)<=?",params![raw,default_age,age],|r|r.get(0))?;
    if allowed != ids.len() as i64 {
        return Err(denied());
    }
    if let Some(id) = list {
        let existing: String = tx
            .query_row(
                "SELECT items FROM lists WHERE id=? AND user=?",
                params![id, user],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(denied)?;
        let mut all: Vec<i64> = serde_json::from_str(&existing)?;
        all.extend(ids);
        seen.clear();
        all.retain(|i| seen.insert(*i));
        tx.execute(
            "UPDATE lists SET items=? WHERE id=? AND user=?",
            params![json!(all).to_string(), id, user],
        )?;
    } else {
        let watched = v["watched"].as_bool().ok_or_else(|| bad("缺少观看状态"))?;
        tx.execute("REPLACE INTO progress(user,media,pos,watched,updated) SELECT ?,value,0,?,? FROM json_each(?)",params![user,watched,now(),raw])?;
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn update(c: &mut Connection, u: &User, op: &str, v: &V) -> Result<()> {
    let id = num(&v["id"]);
    match op {
        "season" | "series" => {
            let (_, m) = media(c, u, id)?;
            if m["kind"] != "tv" {
                return Err(bad("仅适用于剧集"));
            }
            c.execute(
                SAVE_SERIES,
                params![
                    u.id,
                    v["watched"] == true,
                    now(),
                    id,
                    strval(&m["show"]),
                    op == "series",
                    num(&m["season"]),
                    Settings::read(c)?.default_age,
                    u.age
                ],
            )?;
        }
        "list" | "progress" if v.get("ids").is_some() => {
            let age = Settings::read(c)?.default_age;
            batch(c, u.id, u.age, age, v, (op == "list").then_some(id))?;
        }
        "list" => {
            let name = strval(&v["name"]);
            let kind = strval(&v["kind"]);
            if name.is_empty() || !matches!(kind, "collection" | "playlist") {
                return Err(bad("请输入列表名称"));
            }
            let ids: Vec<i64> =
                serde_json::from_value(v["items"].clone()).map_err(|_| bad("列表格式错误"))?;
            let items = json!(ids).to_string();
            let allowed:i64=c.query_row("SELECT count(*) FROM json_each(?) j JOIN browse b ON b.id=j.value WHERE coalesce(b.age,?)<=?",params![items,Settings::read(c)?.default_age,u.age],|r|r.get(0))?;
            if allowed != ids.len() as i64 {
                return Err(denied());
            }
            if id == 0 {
                c.execute(
                    "INSERT INTO lists(user,name,kind,items) VALUES(?,?,?,?)",
                    params![u.id, name, kind, items],
                )?;
            } else {
                c.execute(
                    "UPDATE lists SET name=?,items=? WHERE user=? AND id=?",
                    params![name, items, u.id, id],
                )?;
            }
        }
        "removeList" => {
            c.execute("DELETE FROM lists WHERE user=? AND id=?", params![u.id, id])?;
        }
        "progress" => {
            let (_, m, _) = record(c, u, id)?;
            let duration = m["duration"].as_f64().unwrap_or_default();
            let pos = v["pos"]
                .as_f64()
                .unwrap_or_default()
                .clamp(0., duration.max(0.));
            let watched = v["watched"]
                .as_bool()
                .unwrap_or(duration > 0. && pos >= duration * 0.95);
            c.execute(
                "INSERT INTO progress VALUES(?,?,?,?,?) ON CONFLICT(user,media) DO UPDATE SET pos=excluded.pos,watched=excluded.watched,updated=excluded.updated WHERE progress.pos!=excluded.pos OR progress.watched!=excluded.watched",
                params![u.id, id, if watched { 0. } else { pos }, watched, now()],
            )?;
        }

        _ => return Err(bad("未知操作")),
    }
    Ok(())
}
#[test]
fn batch_progress() -> Result<()> {
    let mut c = Connection::open_in_memory()?;
    c.execute_batch(r#"CREATE TABLE media(id INTEGER,lib INTEGER,data TEXT,edits TEXT DEFAULT '{}');
CREATE TABLE progress(user INTEGER,media INTEGER,pos REAL,watched INTEGER,updated INTEGER,PRIMARY KEY(user,media));
INSERT INTO media(id,lib,data) VALUES(1,1,'{"show":"A","season":1}'),(2,1,'{"show":"A","season":2}'),(3,2,'{"show":"A"}'),(4,1,'{"show":"B"}'),(5,1,'{"show":"A","age":18}');"#)?;
    for watched in [true, false] {
        batch(
            &mut c,
            7,
            12,
            0,
            &json!({"ids":[1,2,1],"watched":watched}),
            None,
        )?;
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM progress WHERE user=7 AND watched=? AND pos=0",
                [watched],
                |r| r.get::<_, i64>(0)
            )?,
            2
        );
    }
    assert!(batch(&mut c, 7, 12, 0, &json!({"ids":[1,5],"watched":true}), None).is_err());
    assert_eq!(
        c.query_row("SELECT sum(watched) FROM progress", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    Ok(())
}
#[test]
fn whole_series_progress() -> Result<()> {
    let c = Connection::open_in_memory()?;
    c.execute_batch(r#"CREATE TABLE media(id INTEGER,lib INTEGER,data TEXT,edits TEXT DEFAULT '{}');
CREATE TABLE progress(user INTEGER,media INTEGER,pos REAL,watched INTEGER,updated INTEGER,PRIMARY KEY(user,media));
INSERT INTO media(id,lib,data) VALUES(1,1,'{"show":"A","season":1}'),(2,1,'{"show":"A","season":2}'),(3,2,'{"show":"A"}'),(4,1,'{"show":"B"}'),(5,1,'{"show":"A","age":18}');"#)?;
    for watched in [true, false] {
        assert_eq!(
            c.execute(
                SAVE_SERIES,
                params![7, watched, 100, 1, "A", true, 1, 0, 12]
            )?,
            2
        );
        let count: i64 = c.query_row(
            "SELECT count(*) FROM progress WHERE user=7 AND watched=? AND pos=0",
            [watched],
            |r| r.get(0),
        )?;
        assert_eq!(count, 2);
    }
    Ok(())
}
