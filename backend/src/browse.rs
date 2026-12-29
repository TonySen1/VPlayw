use super::*;
use api::{User, rows};

pub fn init(c: &Connection) -> Result<()> {
    let fields = "id,lib,data->>'kind',data->>'show',data->>'age',data->>'year',data->>'height',data->>'genre',coalesce(nullif(data->>'sortTitle',''),data->>'title'),data->>'duration',data->>'album',data->>'track',data->>'season',data->>'episode',lower(concat_ws(' ',data->>'title',data->>'show',data->>'genre',data->>'year',data->>'artist',data->>'album',data->>'director',data->>'cast',data->>'tags',case when data->>'kind'='tv' then printf('S%02dE%02d',data->>'season',data->>'episode') end))";
    c.execute_batch(&format!("BEGIN;
 CREATE TABLE IF NOT EXISTS browse(id INTEGER PRIMARY KEY,lib INTEGER,kind,series,age,year INTEGER,height INTEGER,genre,title,duration,album,track,season,episode,terms);
 CREATE INDEX IF NOT EXISTS by_episode ON browse(lib,kind,series,season,episode);
 CREATE INDEX IF NOT EXISTS by_library ON browse(lib,id DESC);
 CREATE INDEX IF NOT EXISTS by_series ON browse(lib,kind,series);
 CREATE INDEX IF NOT EXISTS by_kind ON browse(kind);
 CREATE INDEX IF NOT EXISTS by_year ON browse(year);
 CREATE INDEX IF NOT EXISTS by_height ON browse(height);
 CREATE INDEX IF NOT EXISTS by_seen ON progress(user,watched,media);
 CREATE INDEX IF NOT EXISTS by_time ON progress(user,updated DESC);
 CREATE TRIGGER IF NOT EXISTS browse_insert AFTER INSERT ON media BEGIN
 DELETE FROM browse WHERE id=new.id; INSERT INTO browse SELECT {fields} FROM (SELECT new.id id,new.lib lib,json_patch(new.data,new.edits) data); END;
 CREATE TRIGGER IF NOT EXISTS browse_update AFTER UPDATE OF data,edits,lib ON media BEGIN
 DELETE FROM browse WHERE id=new.id; INSERT INTO browse SELECT {fields} FROM (SELECT new.id id,new.lib lib,json_patch(new.data,new.edits) data); END;
 CREATE TRIGGER IF NOT EXISTS browse_delete AFTER DELETE ON media BEGIN DELETE FROM browse WHERE id=old.id; END;
 INSERT INTO browse SELECT {fields} FROM (SELECT id,lib,json_patch(data,edits) data FROM media WHERE id NOT IN (SELECT id FROM browse));
 COMMIT;"))?;
    Ok(())
}
pub fn fetch(c: &Connection, u: &User, ids: &V) -> Result<Vec<V>> {
    rows(&mut c.prepare("SELECT json_set(json_patch(data,edits),'$.age',coalesce(json_extract(json_patch(data,edits),'$.age'),?4),'$.path',CASE WHEN ?3 THEN m.path END,'$.id',m.id,'$.lib',m.lib,'$.pos',coalesce(pos,0),'$.watched',coalesce(watched,0),'$.updated',coalesce(updated,0)) FROM json_each(?5) j JOIN media m ON m.id=j.value LEFT JOIN progress ON m.id=progress.media AND user=?1 WHERE coalesce(json_extract(json_patch(data,edits),'$.age'),?4)<=?2 ORDER BY j.key")?,params![u.id,u.age,u.admin,Settings::read(c)?.default_age,ids.to_string()])
}
pub fn home(c: &Connection, u: &User, lib: i64) -> Result<Vec<V>> {
    let mut ids=rows(&mut c.prepare("select cast(id as text) from browse where (?1=0 or lib=?1) and coalesce(age,?2)<=?3 order by id desc limit 30")?,params![lib,Settings::read(c)?.default_age,u.age])?;
    let mut recent=rows(&mut c.prepare("select cast(id as text) from progress join browse on id=media where user=?1 and (?2=0 or lib=?2) and coalesce(age,?3)<=?4 and (pos>=5 or (kind='tv' and watched)) order by updated desc limit 30")?,params![u.id,lib,Settings::read(c)?.default_age,u.age])?;
    let next=rows(&mut c.prepare("select coalesce(cast((select n.id from browse n left join progress p on p.media=n.id and p.user=?1 where n.lib=b.lib and n.kind='tv' and n.series=b.series and coalesce(n.age,?3)<=?4 and (n.season,n.episode)>(b.season,b.episode) and not coalesce(p.watched,0) order by n.season,n.episode limit 1) as text),'null') from browse b where b.id in(select value from json_each(?2)) and b.kind='tv' and exists(select 1 from progress where user=?1 and media=b.id and watched)").map_err(Error::from)?,params![u.id,json!(recent).to_string(),Settings::read(c)?.default_age,u.age])?;
    recent.extend(next);
    for i in recent {
        if !ids.contains(&i) {
            ids.push(i)
        }
    }
    fetch(c, u, &json!(ids))
}

// Bind JSON strings as plain text, not serialized JSON literals.
fn sql_value(v: &V) -> &dyn rusqlite::ToSql {
    match v {
        V::String(s) => s,
        _ => v,
    }
}
fn genres(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(['/', ',', '、', ';'])
        .map(str::trim)
        .filter(|tag| !tag.is_empty())
}

pub fn page(c: &Connection, u: &User, v: &V) -> Result<V> {
    let age = Settings::read(c)?.default_age;
    let mut args = vec![json!(u.id), json!(age), json!(u.age)];
    let mut sql=" FROM browse b LEFT JOIN progress p ON p.media=b.id AND p.user=? WHERE coalesce(b.age,?)<=?".to_owned();
    let lib = num(&v["lib"]);
    if lib > 0 {
        sql.push_str(" AND lib=?");
        args.push(json!(lib));
    }
    for (k, col) in [
        ("kind", "kind"),
        ("show", "series"),
        ("q", "instr(terms,lower(?))>0"),
    ] {
        if !strval(&v[k]).is_empty() {
            sql.push_str(&format!(" AND {col}"));
            if k != "q" {
                sql.push_str("=?")
            }
            args.push(v[k].clone());
        }
    }
    let facets = if num(&v["offset"]) == 0 && v["idsOnly"] != true && v["include_facets"] != false {
        let mut facets = rows(
            &mut c.prepare(&format!(
                "SELECT DISTINCT json_object('year',year,'genre',genre,'kind',kind){sql} ORDER BY year,kind"
            ))?,
            rusqlite::params_from_iter(args.iter().map(sql_value)),
        )?;
        let tags = facets
            .iter()
            .flat_map(|x| genres(strval(&x["genre"])).map(str::to_owned))
            .collect::<std::collections::BTreeSet<_>>();
        for x in &mut facets {
            x.as_object_mut().unwrap().remove("genre");
        }
        facets.dedup();
        facets.extend(tags.into_iter().map(|genre| json!({"genre":genre})));
        facets
    } else {
        vec![]
    };
    for (k, col) in [
        ("year", "year"),
        ("height", "height"),
        ("watched", "coalesce(watched,0)"),
    ] {
        if v[k].is_number() || !strval(&v[k]).is_empty() {
            sql.push_str(&format!(" AND {col}=?"));
            args.push(if k == "watched" {
                json!(
                    v[k].as_i64()
                        .unwrap_or_else(|| strval(&v[k]).parse().unwrap_or_default())
                )
            } else {
                v[k].clone()
            });
        }
    }
    if !strval(&v["genre"]).is_empty() {
        // Match the very same trimmed tokens used by facets.
        c.create_scalar_function(
            "has_genre",
            2,
            rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC
                | rusqlite::functions::FunctionFlags::SQLITE_UTF8,
            |ctx| {
                let genre = ctx.get::<Option<String>>(0)?.unwrap_or_default();
                let tag = ctx.get::<String>(1)?;
                Ok(genres(&genre).any(|g| g == tag))
            },
        )?;
        sql.push_str(" AND has_genre(genre,?)");
        args.push(json!(strval(&v["genre"])));
    }
    sql.push_str(match strval(&v["pixels"]) {
        "4K" => " AND height>=2160",
        "1080p" => " AND height>=1080 AND height<2160",
        "720p 及以下" => " AND height>0 AND height<1080",
        _ => "",
    });
    let order = match strval(&v["sort"]) {
        "name" => "title COLLATE NOCASE,",
        "year" => "year DESC,",
        "album" => "album,track,",
        "duration" => "duration DESC,",
        _ => "",
    };
    let group = v["grouped"] == true;
    if !group && v["idsOnly"] != true {
        let total: i64 = c.query_row(
            &format!("SELECT count(*){sql}"),
            rusqlite::params_from_iter(args.iter().map(sql_value)),
            |r| r.get(0),
        )?;
        args.push(json!(v["limit"].as_u64().unwrap_or(80).clamp(1, 150)));
        args.push(json!(num(&v["offset"]).max(0)));
        let ids = rows(
            &mut c.prepare(&format!(
                "SELECT cast(id as text){sql} ORDER BY {order}id DESC LIMIT ? OFFSET ?"
            ))?,
            rusqlite::params_from_iter(args.iter().map(sql_value)),
        )?;
        let items = fetch(c, u, &json!(ids))?;
        return Ok(json!({"items":items,"total":total,"facets":facets}));
    }
    let key = if group {
        "CASE WHEN kind='tv' AND series!='' THEN lib||':'||series ELSE 'item:'||id END"
    } else {
        "cast(id as text)"
    };
    if v["idsOnly"] == true {
        let mut q = c.prepare(&format!("SELECT id,{key}{sql} ORDER BY {order}id DESC"))?;
        let mut groups = HashMap::<String, Vec<i64>>::new();
        let mut keys = Vec::new();
        for pair in q.query_map(
            rusqlite::params_from_iter(args.iter().map(sql_value)),
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )? {
            let (id, key) = pair?;
            if !groups.contains_key(&key) {
                keys.push(key.clone());
            }
            groups.entry(key).or_default().push(id);
        }
        return Ok(
            json!({"groups":groups,"keys":keys,"ids":keys.iter().flat_map(|k|&groups[k]).collect::<Vec<_>>()}),
        );
    }
    let bind = || rusqlite::params_from_iter(args.iter().map(sql_value));
    let total: i64 = c.query_row(&format!("SELECT count(distinct {key}){sql}"), bind(), |r| {
        r.get(0)
    })?;
    let limit = v["limit"].as_u64().unwrap_or(80).clamp(1, 150);
    let offset = num(&v["offset"]).max(0);
    // Only materialize membership for the selected page. Preserve filtered card
    // ordering separately from the resume episode, which may be outside the filter.
    let query=format!("WITH ranked AS (
        SELECT b.id,{key} AS g,row_number() OVER (ORDER BY {order}b.id DESC) AS n {sql}
    ), page AS (SELECT g,min(n) AS first FROM ranked GROUP BY g ORDER BY first LIMIT {limit} OFFSET {offset})
    SELECT json_group_array(r.id ORDER BY r.n) FROM page JOIN ranked r ON r.g=page.g GROUP BY page.first ORDER BY page.first");
    let members = rows(&mut c.prepare(&query)?, bind())?;
    let mut ids: Vec<_> = members.iter().map(|m| num(&m[0])).collect();
    let mut by_card = vec![Vec::new(); ids.len()];
    let mut q=c.prepare("SELECT j.key,json_object('id',e.id,'watched',coalesce(p.watched,0),'pos',coalesce(p.pos,0),'updated',coalesce(p.updated,0))
        FROM json_each(?) j CROSS JOIN browse card ON card.id=j.value
        JOIN browse e ON e.lib=card.lib AND e.series=card.series AND e.kind='tv'
        LEFT JOIN progress p ON p.media=e.id AND p.user=?
        WHERE card.kind='tv' AND card.series!='' AND coalesce(e.age,?)<=?
        ORDER BY j.key,e.season,e.episode,e.id")?;
    for row in q.query_map(params![json!(ids).to_string(), u.id, age, u.age], |r| {
        Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
    })? {
        let (index, raw) = row?;
        by_card[index].push(serde_json::from_str::<V>(&raw)?);
    }
    for (id, episodes) in ids.iter_mut().zip(&by_card) {
        let unseen = |e: &&V| e["watched"] == 0;
        let playing = episodes
            .iter()
            .filter(unseen)
            .filter(|e| e["pos"].as_f64().unwrap_or_default() > 0.)
            .max_by_key(|e| num(&e["updated"]));
        let next = episodes
            .iter()
            .enumerate()
            .filter(|(_, e)| e["watched"] == 1)
            .max_by_key(|(_, e)| num(&e["updated"]))
            .and_then(|(i, _)| episodes.get(i + 1))
            .filter(unseen);
        if let Some(e) = playing
            .or(next)
            .or_else(|| episodes.iter().find(unseen))
            .or(episodes.first())
        {
            *id = num(&e["id"]);
        }
    }
    let mut items = fetch(c, u, &json!(ids))?;
    for ((x, episodes), members) in items.iter_mut().zip(by_card).zip(members) {
        if !episodes.is_empty() {
            x["members"] = members;
            x["total"] = json!(episodes.len());
            x["unseen"] = json!(episodes.iter().filter(|e| e["watched"] == 0).count());
        }
    }
    Ok(json!({"items":items,"total":total,"facets":facets}))
}
#[test]
fn filtered_groups_and_upserts() -> Result<()> {
    let c = Connection::open_in_memory()?;
    crate::init(&c)?;
    init(&c)?;
    c.execute_batch("INSERT INTO libs VALUES(1,'TV','tv','[]');INSERT INTO users(id,name,age,admin) VALUES(1,'viewer',12,0);")?;
    for id in 1..=3 {
        let data = json!({"kind":"tv","show":"明朝","title":"Part","season":1,"episode":id,"year":"2019","height":1080,"age":if id==3{18}else{8}});
        c.execute(
            "INSERT INTO media(id,lib,path,data) VALUES(?,1,?,?)",
            params![id, id.to_string(), data.to_string()],
        )?;
    }
    c.execute_batch("INSERT INTO progress VALUES(1,2,8,0,100);INSERT INTO media(lib,path,data) VALUES(1,'1','{}') ON CONFLICT(lib,path) DO UPDATE SET edits='{}'")?;
    let u = User {
        id: 1,
        name: "viewer".into(),
        admin: false,
        age: 12,
        expires: 0,
        avatar: String::new(),
    };
    let q = json!({"q":"明朝","year":"2019","pixels":"1080p","grouped":true,"watched":"0"});
    let r = page(&c, &u, &q)?;
    assert_eq!(r["total"], 1);
    assert_eq!(r["items"][0]["id"], 2);
    assert_eq!(r["items"][0]["members"], json!([2, 1]));
    assert_eq!(
        page(&c, &u, &json!({"show":"明朝","limit":1,"offset":1}))?["items"][0]["id"],
        1
    );
    assert_eq!(page(&c, &u, &json!({"q":"S01E03"}))?["total"], 0);
    c.execute("DELETE FROM media WHERE id=1", [])?;
    assert_eq!(page(&c, &u, &q)?["items"][0]["total"], 1);
    Ok(())
}

#[test]
fn exact_genres_and_group_pages() -> Result<()> {
    let c = Connection::open_in_memory()?;
    crate::init(&c)?;
    init(&c)?;
    c.execute_batch("INSERT INTO libs VALUES(1,'TV','tv','[]'); INSERT INTO users(id,name,age,admin) VALUES(1,'viewer',18,0);")?;
    let u = User {
        id: 1,
        name: "viewer".into(),
        admin: false,
        age: 18,
        expires: 0,
        avatar: String::new(),
    };
    for id in 1..=5 {
        let data = json!({"kind":"tv","age":0,"show":if id<4{"A"}else{"B"},"title":"series","season":1,"episode":id,"genre":if id<4{" 科幻 / 动作, 冒险、动作; ; "}else{"科幻片;冒险"}});
        c.execute(
            "INSERT INTO media(id,lib,path,data) VALUES(?,1,?,?)",
            params![id, id.to_string(), data.to_string()],
        )?;
    }
    c.execute_batch("INSERT INTO progress VALUES(1,1,0,1,1),(1,3,10,0,2)")?;
    let r = page(&c, &u, &json!({"genre":"科幻"}))?;
    assert_eq!(r["total"], 3);
    assert_eq!(
        r["facets"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|x| x["genre"].as_str())
            .collect::<Vec<_>>(),
        ["冒险", "动作", "科幻", "科幻片"]
    );
    assert_eq!(page(&c, &u, &json!({"genre":"幻"}))?["total"], 0);
    for (offset, id, count) in [(0, 4, 2), (1, 3, 3)] {
        let r = page(
            &c,
            &u,
            &json!({"grouped":true,"limit":1,"offset":offset,"include_facets":false}),
        )?;
        assert_eq!(r["total"], 2);
        assert_eq!(r["facets"], json!([]));
        assert_eq!(r["items"][0]["id"], id);
        assert_eq!(r["items"][0]["total"], count);
        assert_eq!(r["items"][0]["unseen"], 2);
    }
    Ok(())
}
