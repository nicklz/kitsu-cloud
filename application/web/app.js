const page = document.body.dataset.studio,
  host = document.querySelector("#workspace");
import { mountMotion } from "/motion.js";
mountMotion();
async function start() {
  if (page === "home") {
    const { mountGallery } = await import("/gallery.js");
    mountGallery();
  }
  if (page === "editor") {
    const { contentEditor } = await import("/content-editor.js");
    contentEditor(host);
  }
  if (page === "wall") {
    const { wall } = await import("/wall.js");
    await wall(host);
  }
  if (page === "system") {
    const { journal } = await import("/journal.js");
    await journal(host);
  }
  if (page === "booking") {
    const { reservations } = await import("/calendar.js");
    await reservations(host);
  }
}
start().catch(() => {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = "The studio could not load. ";
  const retry = document.createElement("button");
  retry.textContent = "Try again";
  retry.onclick = () => location.reload();
  message.append(retry);
  host.prepend(message);
});
