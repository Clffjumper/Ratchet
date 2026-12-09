"""Honest check of the text side on hand-written complaints that are NOT from the training templates.

The expected answers are my own judgement of a sensible category and severity, so a few are debatable. The point is to see how the model
behaves on natural wording, typos and vague reports, which the synthetic training data does not cover well.
Run:  ml\\.venv\\Scripts\\python.exe ml\\eval_realistic.py
"""
from collections import Counter
import analyzer
from common import two_level

# (title, description, zone, expected category, expected severity, expect safety flag)
CASES = [
 ("Fan not rotating", "The fan above the back benches doesn't rotate at all, switch is on but nothing happens.", "LH 204", "Electrical", "Medium", False),
 ("Light flickering", "Tube light in our classroom keeps blinking, hurts the eyes during lectures.", "LH 101", "Electrical", "Medium", False),
 ("Sparks from socket", "When I plugged in my laptop charger there were sparks and the socket turned black.", "CL 3", "Electrical", "Major", True),
 ("Wires hanging out", "Some wires are hanging out of the switch board near the door, kids can touch them.", "Block A, 2nd floor", "Electrical", "Major", True),
 ("Burning smell", "There is a smell of burning coming from the AC unit and it makes a buzzing sound.", "Seminar hall", "Electrical", "Major", True),
 ("Socket loose", "The plug point near my desk is a little loose, charger keeps slipping out.", "Library", "Electrical", "Minor", False),
 ("Tap leaking", "Tap in the washroom is leaking all the time, water is getting wasted.", "Boys hostel washroom", "Plumbing", "Medium", False),
 ("Water on the floor", "A pipe has burst in the corridor and water is flowing everywhere, reaching the electrical board.", "Main building corridor", "Plumbing", "Major", True),
 ("Flush not working", "Flush in the second toilet doesn't work, have to use a bucket.", "Girls hostel, 3rd floor", "Plumbing", "Medium", False),
 ("Drain smell", "The drain behind the canteen is blocked and smells terrible.", "Canteen", "Cleaning / Sanitation", "Medium", False),
 ("Basin drips", "The basin tap drips slowly, not urgent.", "Chemistry lab", "Plumbing", "Minor", False),
 ("Door stuck", "The classroom door is stuck and we can hardly close it.", "LH 008", "Carpentry", "Medium", False),
 ("Window glass broken", "Window glass is broken and sharp pieces are lying near the benches.", "LH-12", "Carpentry", "Major", True),
 ("Paint coming off", "Paint on the door is coming off in small flakes.", "Admin block", "Carpentry", "Minor", False),
 ("Cupboard hinge", "Cupboard hinge fell off, the door will not stay up.", "Staff room, Block C", "Carpentry", "Medium", False),
 ("Crack in wall", "There is a long crack on the wall near the staircase and it seems to be growing every week.", "Block B, ground floor", "Civil / Structural", "Medium", False),
 ("Big crack in column", "A wide diagonal crack has appeared on the column in the corridor, looks unsafe.", "Auditorium", "Civil / Structural", "Major", True),
 ("Ceiling piece fell", "A piece of the ceiling fell down in the middle of the lecture, luckily no one was hurt.", "LH 101", "Civil Maintenance", "Major", True),
 ("Hairline crack", "A thin hairline crack in the plaster near the window, just a small one.", "CSE department office", "Civil / Structural", "Minor", False),
 ("Roof leaking", "Roof is leaking in the rain and water drips on the benches.", "Seminar Hall 2", "Civil / Structural", "Medium", False),
 ("Tiles broken", "Few floor tiles are broken and people are tripping over them.", "Main building corridor", "Civil Maintenance", "Medium", False),
 ("Bench broken", "One bench is broken, the leg has come out and nobody can sit on it.", "LH 204", "Furniture", "Medium", False),
 ("Chair wobbles", "The chair wobbles a bit when you sit, one screw is missing.", "Library reading hall", "Furniture", "Minor", False),
 ("Sharp edge on desk", "The desk has a sharp metal edge sticking out which cut my friend's hand.", "Computer Lab 2", "Furniture", "Major", True),
 ("Whiteboard cracked", "The whiteboard has cracked and the marker does not write well.", "CL-05", "Furniture", "Medium", False),
 ("Wifi slow", "Wifi is very slow in the hostel in the evenings.", "Hostel B, room 214", "IT / Networking", "Minor", False),
 ("Projector no display", "Projector is on but shows no signal, laptop is connected with HDMI.", "LH 101", "IT / Networking", "Medium", False),
 ("Lab network down", "Internet is down in the whole lab and our practical exam is going on right now.", "Computer Lab 2", "IT / Networking", "Major", False),
 ("PC not booting", "My desktop does not start, the screen stays black.", "Electronics Lab", "IT / Networking", "Medium", False),
 ("Keyboard key", "Space key of the keyboard is stuck.", "Computer Lab 2", "IT / Networking", "Minor", False),
 ("Washroom dirty", "Washroom has not been cleaned for three days and is very dirty.", "Boys hostel washroom", "Cleaning / Sanitation", "Medium", False),
 ("Dustbin full", "Dustbin outside the class is full, can someone empty it.", "Block A, 2nd floor", "Cleaning / Sanitation", "Minor", False),
 ("Dust on benches", "Benches are dusty, nobody has cleaned this week.", "LH 008", "Cleaning / Sanitation", "Minor", False),
 ("Lift stuck", "The lift got stuck between floors with three people inside for twenty minutes.", "Admin block", "Mechanical", "Major", True),
 ("Pump not working", "Water pump motor is not starting so there is no water on the top floor.", "Boys hostel washroom", "Mechanical", "Medium", False),
 ("Generator noise", "Generator makes a little noise when it starts, maybe needs oil.", "Admin block", "Mechanical", "Minor", False),
 ("Street light off", "Street light near gate 2 is off, very dark at night.", "Gate 2", "Other", "Medium", False),
 ("Stray dogs", "Stray dogs are gathering near the parking and chase students at night.", "Parking area", "Other", "Medium", False),
 ("Open manhole", "The manhole cover near the playground is missing and the hole is open.", "Playground", "Other", "Major", True),
 ("Signboard", "The department signboard is faded and difficult to read.", "CSE department office", "Other", "Minor", False),
 ("Fire exit blocked", "Chairs are piled up in front of the fire exit door so it cannot be opened.", "Auditorium", "Other", "Major", True),
 ("Please fix", "Please fix this problem as soon as possible.", "", "Other", "Medium", False),
 ("Fan makes noise", "Ceiling fan makes a loud noise but no sparks or smell, it just rattles.", "LH 204", "Electrical", "Minor", False),
 ("Not smoking", "Switch board is not smoking and there are no sparks but the cover is cracked.", "Block C", "Electrical", "Minor", False),
 ("AC not cooling", "AC is running but the room is not getting cooler.", "Seminar hall", "Electrical", "Medium", False),
 ("Water cooler", "The water cooler gives lukewarm water only.", "Library", "Plumbing", "Minor", False),
 ("Rusted rebar", "Concrete has fallen off the beam near the entrance and the rusted steel bars are visible.", "Block B, ground floor", "Civil / Structural", "Major", True),
 ("Dampness", "There is dampness on the wall below the window after every rain.", "Hostel B, room 214", "Civil Maintenance", "Medium", False),
]


def main():
    cat_ok = sev_ok = safe_ok = near = 0; sev_conf = Counter(); misses = []
    for title, desc, zone, ecat, esev, esafe in CASES:
        esev = two_level(esev)      # the expectations below were written with three levels: Medium now means Major
        r = analyzer.analyze_report(title, desc, zone, [], existing=[])
        c, s, h = r["suggested_category"], r["suggested_severity"], r["safety_concern"]["show"]
        cat_ok += c == ecat; sev_ok += s == esev; safe_ok += h == esafe
        near += 1; sev_conf[(esev, s)] += 1    # with two levels "within one level" is always true
        if c != ecat or s != esev or h != esafe: misses.append((title, f"expected {ecat}/{esev}/{'safety' if esafe else '-'}", f"got {c}/{s}/{'safety' if h else '-'}"))
    n = len(CASES)
    print(f"{n} hand-written complaints  |  category {cat_ok}/{n} ({cat_ok/n:.0%})  |  severity exact {sev_ok}/{n} ({sev_ok/n:.0%}), within one level {near}/{n} ({near/n:.0%})  |  safety flag {safe_ok}/{n} ({safe_ok/n:.0%})")
    print("severity (expected -> predicted):", {f"{a}->{b}": v for (a, b), v in sorted(sev_conf.items())})
    print("\nMISSES:"); [print(" -", t, "|", e, "|", g) for t, e, g in misses]


if __name__ == "__main__":
    main()
