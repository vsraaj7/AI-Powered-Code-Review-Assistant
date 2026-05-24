const password = "hardcoded123";
const apiKey = "sk-abc123secretkey";

function getUserData(userId) {
  const query = "SELECT * FROM users WHERE id = " + userId;
  return db.execute(query);
}

function login(user, pass) {
  if (pass == password) {
    return true;
  }
}
