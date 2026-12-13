import { Button } from './Button';

export function PlanCard() {
  return (
    <div className="plan">
      <div className="brand sm"><span className="mark" />Tidewell</div>
      <h2>Auto-reminders</h2>
      <p>A friendly nudge 3 days before and 7 days after the due date. 34 of 50 used.</p>
      <Button variant="primary" testId="edit-reminders">Edit schedule</Button>
      <div className="plan-art">✉</div>
    </div>
  );
}
