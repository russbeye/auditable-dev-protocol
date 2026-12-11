const express = require("express");
const {postCharge} = require("./charge");

const app = express();
app.use(express.json());
app.post("/charges", postCharge);
app.listen(process.env.PORT || 3000);
