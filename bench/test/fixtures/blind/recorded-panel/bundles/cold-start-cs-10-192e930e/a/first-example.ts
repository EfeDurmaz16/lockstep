import Harbor from "harbor-node";

const harbor = new Harbor({ token: process.env.HARBOR_TOKEN });
const customer = await harbor.customers.retrieve("cus_8Qk2mVx41");
console.log(customer.email);
