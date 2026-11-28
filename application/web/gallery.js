export function mountGallery() {
  const grid = document.querySelector(".botanical-grid"),
    viewer = document.querySelector("#plateViewer");
  if (!grid || !viewer) return;
  const items = [...grid.querySelectorAll("button")],
    photo = viewer.querySelector("img"),
    caption = viewer.querySelector("figcaption");
  let active = 0,
    opener;
  const display = (i) => {
    active = (i + items.length) % items.length;
    const image = items[active].querySelector("img");
    photo.src = image.src;
    photo.alt = image.alt;
    caption.textContent =
      items[active].querySelector(".plate-name").textContent;
  };
  items.forEach((item, i) =>
    item.addEventListener("click", () => {
      opener = item;
      display(i);
      viewer.showModal();
    }),
  );
  viewer.querySelector("[data-prev]").onclick = () => display(active - 1);
  viewer.querySelector("[data-next]").onclick = () => display(active + 1);
  viewer.querySelector("[data-close]").onclick = () => viewer.close();
  viewer.addEventListener("close", () =>
    opener?.focus({ preventScroll: true }),
  );
  viewer.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      display(active - 1);
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      display(active + 1);
    }
  });
}
