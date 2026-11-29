module.exports=(db,userId)=>db.prepare("INSERT OR IGNORE INTO Langs(user_id,lang) VALUES (?,'rus')").run(userId).changes>0;
