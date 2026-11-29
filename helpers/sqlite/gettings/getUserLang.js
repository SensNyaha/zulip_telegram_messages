module.exports=(db,userId)=>db.prepare('SELECT lang FROM Langs WHERE user_id=?').get(userId)?.lang==='eng'?'eng':'rus';
