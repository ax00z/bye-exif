const $ = (id) => document.getElementById(id);
const form = $("form");
const input = $("photo");
const drop = $("drop");
let link;

function reset() {
  $("error").textContent = "";
  $("result").hidden = true;
  $("chosen").textContent = input.files[0]?.name ?? "Choose a photo";
}

function show(found) {
  $("summary").textContent = found.length ? "Found and removed" : "No hidden data found";
  $("found").replaceChildren(...found.flatMap(({ label, value }) => {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    return [term, detail];
  }));
  $("result").hidden = false;
}

input.addEventListener("change", reset);
for (const name of ["dragenter", "dragover"]) {
  drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.add("over"); });
}
for (const name of ["dragleave", "drop"]) {
  drop.addEventListener(name, (event) => { event.preventDefault(); drop.classList.remove("over"); });
}
drop.addEventListener("drop", (event) => {
  if (!event.dataTransfer.files.length) return;
  input.files = event.dataTransfer.files;
  reset();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  reset();
  $("submit").disabled = true;
  $("submit").textContent = "Cleaning…";
  try {
    const response = await fetch(form.action, {
      method: "POST", body: new FormData(form), headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error ?? "Something went wrong. Please try again.");
    }
    const blob = await response.blob();
    URL.revokeObjectURL(link);
    link = URL.createObjectURL(blob);
    $("download").href = link;
    $("download").download = response.headers.get("Content-Disposition").match(/filename="?([^";]+)/)[1];
    show(JSON.parse(response.headers.get("X-Found")));
  } catch (error) {
    $("error").textContent = error instanceof TypeError ? "Could not reach the server." : error.message;
  } finally {
    $("submit").disabled = false;
    $("submit").textContent = "Clean photo";
  }
});
