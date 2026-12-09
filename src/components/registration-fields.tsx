"use client";
import {useState} from "react";
export function RegistrationFields({npi="",defaults={},facilityType=false}:{npi?:string;defaults?:Record<string,string>;facilityType?:boolean}) {
 const [kind,setKind]=useState(defaults.organization_type??"healthcare");
 return <div className="registration-declarations">
  <fieldset className="organization-type"><legend>Organization type</legend>{[["healthcare","Healthcare Facility"],["training","Training Program"],["charity","Charitable Organization"]].map(([value,label])=><label className="declaration-checkbox" key={value}><input type="radio" name="organization_type" value={value} checked={kind===value} onChange={()=>setKind(value)}/>{label}</label>)}</fieldset>
  <label>{kind==="healthcare"?"Facility Name":kind==="training"?"Program Name":"Charity Name"}<input name="organization_name" required minLength={2} maxLength={160} defaultValue={defaults.organization_name} autoComplete="organization"/></label>
  <label>Street address<input name="street_address" required minLength={2} maxLength={200} defaultValue={defaults.street_address} autoComplete="street-address"/></label>
  <div className="form-grid"><label>City<input name="city" required minLength={2} maxLength={100} defaultValue={defaults.city} autoComplete="address-level2"/></label><label>State<input name="state" required pattern="[A-Za-z]{2}" maxLength={2} defaultValue={defaults.state} autoComplete="address-level1"/></label><label>ZIP code<input name="postal_code" required pattern="[0-9]{5}(-[0-9]{4})?" maxLength={10} defaultValue={defaults.postal_code} autoComplete="postal-code"/></label></div>
  {kind==="healthcare"?<label>Facility NPI<input name="facility_npi" type="text" inputMode="numeric" pattern="[0-9]{10}" minLength={10} maxLength={10} required defaultValue={npi} autoComplete="off"/><small>Enter your facility’s 10-digit NPI. Our team reviews the facility before approval.</small></label>:<label>EIN<input name="ein" inputMode="numeric" required pattern="[0-9]{9}" maxLength={9} defaultValue={defaults.ein}/><small>After confirming your email, submit your application and upload {kind==="training"?"proof of accreditation":"your IRS determination letter"} from your account. Approval requires document review.</small></label>}
  {facilityType&&kind==="healthcare"&&<label>Facility type<select name="facility_type"><option value="hospital">Hospital</option><option value="surgery_center">Surgery center</option><option value="surgical_hospital">Surgical hospital</option><option value="physician_office">Physician office</option><option value="other">Other</option></select></label>}
  <label className="declaration-checkbox"><input type="checkbox" name="authorized_facility" value="yes" required/>I certify that I am an authorized employee/officer of this facility with authority to register this account.</label>
  <div className="registration-terms" role="region" aria-label="Terms and Conditions" tabIndex={0}><h3>Terms and Conditions</h3><p>Terms and Conditions</p></div>
  <small>Placeholder — final Terms and Conditions will be provided.</small>
  <label className="declaration-checkbox"><input type="checkbox" name="accept_terms" value="yes" required/>Accept Terms and Conditions</label>
 </div>;
}
